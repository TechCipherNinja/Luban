import { createTool, getMargin } from './tools';

const NO_MODEL = -1e9;
export const STRIDE = 2;

/**
 * The wood on the rotary module: distance from the axis, by length (rows, Y) and angle (columns, B).
 * The bit always points at the axis.
 */
export default class RotaryWork {
    /**
     * @param surface { rows, cols, step, y0, b0, heights } cols cover one full turn
     * @param diameter stock diameter
     * @param coreRadius never cut closer to the axis than this, or the piece comes loose
     */
    constructor(surface, diameter, coreRadius = 0) {
        const { rows, cols, step } = surface;
        this.isRotate = true;
        this.step = step;
        this.rows = rows;
        this.cols = cols;
        this.y0 = surface.y0;
        this.b0 = surface.b0;
        this.top = diameter / 2;
        this.coreRadius = Math.min(Math.max(coreRadius, step), this.top);
        // the bit is placed at every other column
        this.pathCols = cols / STRIDE;
        this.pathColStep = 2 * Math.PI * this.top / this.pathCols;
        this.pad = Math.ceil(3 / step) + 2;
        this.stock = new Float32Array(cols * (rows + 2 * this.pad)).fill(this.top);
        this.target = new Float32Array(this.stock.length).fill(NO_MODEL);
        this.bottom = this.top;
        for (let i = 0; i < rows * cols; i++) {
            const r = Math.min(this.top, Math.max(this.coreRadius, surface.heights[i]));
            this.target[this.pad * cols + i] = r;
            if (r < this.bottom) this.bottom = r;
        }
    }

    clone() {
        const other = Object.create(RotaryWork.prototype);
        Object.assign(other, this);
        other.stock = this.stock.slice();
        return other;
    }

    position(row, col) {
        return { Y: this.y0 + row * this.step, B: this.b0 + col * 360 / this.pathCols };
    }

    mount(toolParams, allowance = 0) {
        const tool = createTool(toolParams);
        const keepTool = createTool(toolParams, getMargin(this.step) + allowance);
        const { stock, target, cols, pad, step } = this;

        const halfTurn = Math.floor(cols / 4) - 1;
        const reachCols = (r) => Math.min(halfTurn, Math.ceil(Math.asin(Math.min(1, r / this.bottom)) * cols / (2 * Math.PI)) + 1);
        const keepRows = Math.min(pad, Math.ceil(keepTool.reach / step));
        const keepCols = reachCols(keepTool.reach);
        const cutRows = Math.min(pad, Math.ceil(tool.reach / step));
        const cutCols = reachCols(tool.reach);
        const sin = [];
        const cos = [];
        for (let j = 0; j <= Math.max(keepCols, cutCols); j++) {
            sin.push(Math.sin(j * 2 * Math.PI / cols));
            cos.push(Math.cos(j * 2 * Math.PI / cols));
        }
        // bit profile looked up by distance from its axis
        const fine = step / 20;
        const tabulate = (t) => {
            const n = Math.ceil(t.reach / fine) + 2;
            const table = new Float32Array(n);
            for (let i = 0; i < n; i++) table[i] = t.height(i * fine);
            // by squared offsets, to spare the caller a call to Math.hypot
            return (u, v) => { const i = Math.round(Math.sqrt(u * u + v * v) / fine); return i < n ? table[i] : Infinity; };
        };
        const keepHeight = tabulate(keepTool);
        const cache = new Float32Array(stock.length).fill(NaN);
        const wrap = (col) => ((col % cols) + cols) % cols;

        const tip = tool.diameter / 2;
        const slope = Math.tan(toolParams.angle / 2 * Math.PI / 180);
        const flatLimit = tool.cutRadius * tool.cutRadius + 1e-9;

        // Radius at which a ray `j` columns away from the bit's centre meets the bit
        const ray = (z, j, dy) => {
            const s = sin[j];
            const c = cos[j];
            if (tool.type === 'flat') {
                const r = z / c;
                return r * r * s * s + dy * dy <= flatLimit ? r : Infinity;
            }
            if (tool.type === 'ball') {
                const centre = z + tool.cutRadius;
                const q = tool.cutRadius * tool.cutRadius - dy * dy - centre * centre * s * s;
                return q < 0 ? Infinity : centre * c - Math.sqrt(q);
            }
            // cone: the distance from the axis is (r * c - z) * slope + tip
            const r0 = z / c;
            const u0 = r0 * s;
            if (u0 * u0 + dy * dy <= tip * tip) return r0;
            const q = tip - z * slope;
            const A = s * s - c * c * slope * slope;
            const B = -c * slope * q;
            const C = dy * dy - q * q;
            const D = B * B - A * C;
            if (D < 0 || Math.abs(A) < 1e-9) return Infinity;
            const root = Math.sqrt(D);
            const r1 = (-B - root) / A;
            const r2 = (-B + root) / A;
            let r = Math.min(r1, r2);
            if (r < r0) r = Math.max(r1, r2);
            return r >= r0 && r * r * s * s + dy * dy <= flatLimit ? r : Infinity;
        };
        /**
         * Visit the cells under the bit.
         * @param out [deepest, average] depth of wood in the way, when given
         * @param isCut remove that wood
         * @returns the highest wood under the bit
         */
        const visit = (row, pathCol, z, out, isCut) => {
            const col = wrap(pathCol * STRIDE);
            let max = 0;
            let sum = 0;
            let n = 0;
            let highest = 0;
            for (let i = -cutRows; i <= cutRows; i++) {
                const base = (row + i + pad) * cols;
                const dy = i * step;
                const rest = flatLimit - dy * dy;
                if (rest < 0) continue;
                const halfWidth = Math.sqrt(rest);
                for (let j = 0; j <= cutCols; j++) {
                    const r = ray(z, j, dy);
                    if (r === Infinity) break;
                    // where the side of the bit ends: wood further out is an overhang the bit passes under
                    const exit = j ? halfWidth / sin[j] + step : Infinity;
                    let c = col + j;
                    if (c >= cols) c -= cols;
                    for (let side = 0; side < 2; side++) {
                        const wood = stock[base + c];
                        if (wood > highest) highest = wood;
                        n++;
                        if (wood > r && wood <= exit) {
                            sum += wood - r;
                            if (wood - r > max) max = wood - r;
                            if (isCut) stock[base + c] = r;
                        }
                        if (!j) break;
                        c = col - j;
                        if (c < 0) c += cols;
                    }
                }
            }
            if (out) {
                out[0] = max;
                out[1] = n ? sum / n : 0;
            }
            return highest;
        };

        return {
            floor: (row, col) => {
                const column = wrap(col * STRIDE);
                const key = (row + pad) * cols + column;
                if (!Number.isNaN(cache[key])) return cache[key];
                // `z` only grows, and wood at an angle can only matter while it can still reach past it
                let z = this.coreRadius - allowance;
                for (let i = 0; i <= 2 * keepRows; i++) {
                    const k = i % 2 ? (i + 1) / 2 : -i / 2;
                    const base = (row + k + pad) * cols;
                    const dy = k * step;
                    for (let j = 0; j <= keepCols; j++) {
                        if (this.top * cos[j] <= z || keepTool.reach * cos[j] <= z * sin[j]) break;
                        for (let side = j ? -1 : 1; side <= 1; side += 2) {
                            const r = target[base + wrap(column + side * j)];
                            if (r * cos[j] > z) {
                                const h = r * cos[j] - keepHeight(r * sin[j], dy);
                                if (h > z) z = h;
                            }
                        }
                    }
                }
                z = Math.max(z + allowance, this.coreRadius);
                cache[key] = z;
                return z;
            },
            bite: (row, col, z, out) => { visit(row, col, z, out, false); },
            clearance: (row, col) => visit(row, col, this.coreRadius, null, false),
            cut: (row, col, z) => { visit(row, col, z, null, true); },
            step
        };
    }

    * leftovers() {
        for (let c = this.pad * this.cols; c < (this.pad + this.rows) * this.cols; c++) {
            yield this.stock[c] - this.target[c];
        }
    }
}
