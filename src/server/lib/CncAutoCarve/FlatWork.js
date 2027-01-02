import { createTool, getMargin } from './tools';

const NO_MODEL = -1e9;

/**
 * The wood on the flat bed: heights on a grid, 0 is the top of the stock.
 *
 * Rows run along Y, columns along X. `target` is the finished surface, `stock` is the wood left.
 */
export default class FlatWork {
    /**
     * @param surface { rows, cols, step, x0, y0, heights } finished surface of the model
     * @param pad widest bit radius that will be used, mm
     */
    constructor(surface, pad = 3) {
        const { rows, cols, step } = surface;
        const p = Math.ceil(pad / step) + 2;
        this.isRotate = false;
        this.step = step;
        this.pad = p;
        this.rows = rows;
        this.cols = cols;
        this.pathCols = cols;
        this.pathColStep = step;
        this.width = cols + 2 * p;
        this.x0 = surface.x0;
        this.y0 = surface.y0;
        this.top = 0;
        this.stock = new Float32Array(this.width * (rows + 2 * p));
        this.target = new Float32Array(this.stock.length).fill(NO_MODEL);
        this.bottom = 0;
        for (let i = 0; i < rows; i++) {
            for (let j = 0; j < cols; j++) {
                const z = Math.min(0, surface.heights[i * cols + j]);
                this.target[(i + p) * this.width + j + p] = z;
                if (z < this.bottom) this.bottom = z;
            }
        }
    }

    clone() {
        const other = Object.create(FlatWork.prototype);
        Object.assign(other, this);
        other.stock = this.stock.slice();
        return other;
    }

    position(row, col) {
        return { X: this.x0 + col * this.step, Y: this.y0 + row * this.step };
    }

    _kernel(tool) {
        const n = Math.ceil(tool.reach / this.step);
        const offsets = [];
        const heights = [];
        for (let i = -n; i <= n; i++) {
            for (let j = -n; j <= n; j++) {
                const h = tool.height(Math.hypot(i, j) * this.step);
                if (h !== Infinity) {
                    offsets.push(i * this.width + j);
                    heights.push(h);
                }
            }
        }
        return { offsets: Int32Array.from(offsets), heights: Float32Array.from(heights) };
    }

    /**
     * Prepare a bit for this grid. `allowance` is left on the floor and on the walls.
     */
    mount(toolParams, allowance = 0) {
        const cut = this._kernel(createTool(toolParams));
        // a little wider, so rounding to the grid never cuts into the model
        const keep = this._kernel(createTool(toolParams, getMargin(this.step) + allowance));
        const { stock, target, width, pad, step } = this;
        const index = (row, col) => (row + pad) * width + col + pad;
        const cache = new Float32Array(stock.length).fill(NaN);
        const area = Math.max(1, cut.offsets.length);

        return {
            /** Lowest the tip can go without touching the finished surface */
            floor: (row, col) => {
                const c = index(row, col);
                if (!Number.isNaN(cache[c])) return cache[c];
                let z = NO_MODEL;
                for (let k = 0; k < keep.offsets.length; k++) {
                    const v = target[c + keep.offsets[k]] - keep.heights[k];
                    if (v > z) z = v;
                }
                z += allowance;
                cache[c] = z;
                return z;
            },
            /** Depth of wood in the way of the bit: [deepest, average over the bit] */
            bite: (row, col, z, out) => {
                const c = index(row, col);
                let max = 0;
                let sum = 0;
                for (let k = 0; k < cut.offsets.length; k++) {
                    const d = stock[c + cut.offsets[k]] - z - cut.heights[k];
                    if (d > 0) {
                        sum += d;
                        if (d > max) max = d;
                    }
                }
                out[0] = max;
                out[1] = sum / area;
            },
            /** Wood height under the bit, for coming down without touching it */
            clearance: (row, col) => {
                const c = index(row, col);
                let z = NO_MODEL;
                for (let k = 0; k < cut.offsets.length; k++) {
                    const v = stock[c + cut.offsets[k]] - cut.heights[k];
                    if (v > z) z = v;
                }
                return z;
            },
            cut: (row, col, z) => {
                const c = index(row, col);
                for (let k = 0; k < cut.offsets.length; k++) {
                    const v = z + cut.heights[k];
                    if (stock[c + cut.offsets[k]] > v) stock[c + cut.offsets[k]] = v;
                }
            },
            step
        };
    }

    /** Wood left above the finished surface, for each cell of the model */
    * leftovers() {
        for (let i = 0; i < this.rows; i++) {
            for (let j = 0; j < this.cols; j++) {
                const c = (i + this.pad) * this.width + j + this.pad;
                yield this.stock[c] - this.target[c];
            }
        }
    }
}
