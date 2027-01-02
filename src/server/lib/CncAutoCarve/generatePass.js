import RotaryWork from './RotaryWork';

// Cuts thinner than this aren't worth the trip
const MIN_CUT = { rough: 0.05, finish: 0.02, detail: 0.06 };
// A cut may be deeper than the profile's step down where it is narrow
const MAX_BITE_FACTOR = 3;
const MAX_ROTATION_SPEED = 2400; // deg/min
const SIMPLIFY_TOLERANCE = 0.008;
// Real moves are a little slower than distance / speed, because of acceleration
const TIME_FACTOR = 1.04;

const round = (v) => Math.round(v * 1000) / 1000;

/**
 * Writes the moves of one pass, and cuts them out of the work at the same time.
 */
class PassWriter {
    constructor(work, mounted, config) {
        this.work = work;
        this.mounted = mounted;
        this.config = config;
        this.data = [];
        this.time = 0;
        this.cutLength = 0;
        this.maxBite = 0;
        this.safe = work.top + config.safetyHeight;
        this.stop = work.top + config.stopHeight;
        this.box = { min: { x: 0, y: Infinity, z: Infinity, b: 0 }, max: { x: 0, y: -Infinity, z: this.stop, b: 0 } };
        if (!work.isRotate) { this.box.min.x = Infinity; this.box.max.x = -Infinity; }
        this.at = null; // { row, col, z }
        this.bites = [0, 0];
    }

    _emit(g, row, col, z, speed) {
        const { work } = this;
        const p = work.position(row, col);
        const q = this.at ? work.position(this.at.row, this.at.col) : p;
        const fromZ = this.at ? this.at.z : z;
        const command = { G: g };
        let linear = (z - fromZ) ** 2;
        let commanded = linear;
        for (const axis of ['X', 'Y', 'B']) {
            if (p[axis] !== undefined) {
                const d = p[axis] - q[axis];
                if (!this.at || Math.abs(d) > 1e-6) command[axis] = round(p[axis]);
                commanded += d * d;
                const mm = axis === 'B' ? d * Math.PI / 180 * Math.max(z, fromZ) : d;
                linear += mm * mm;
                const key = axis.toLowerCase();
                this.box.min[key] = Math.min(this.box.min[key], p[axis]);
                this.box.max[key] = Math.max(this.box.max[key], p[axis]);
            }
        }
        if (!this.at || Math.abs(z - fromZ) > 1e-6) command.Z = round(z);
        linear = Math.sqrt(linear);
        commanded = Math.sqrt(commanded);
        this.at = { row, col, z };
        if (commanded < 1e-6) return;

        // `speed` is along the surface. The machine counts degrees like millimetres.
        let minutes = linear / speed;
        if (work.isRotate) minutes = Math.max(minutes, Math.abs(p.B - q.B) / MAX_ROTATION_SPEED);
        if (g === 1 && z < fromZ) minutes = Math.max(minutes, (fromZ - z) / Math.max(this.config.plungeSpeed, 1));
        command.F = Math.max(1, Math.round(commanded / minutes));
        this.time += commanded / command.F * 60;
        if (g === 1) this.cutLength += linear;
        this.box.min.z = Math.min(this.box.min.z, z);
        this.data.push(command);
    }

    begin(row, col) {
        const { jogSpeed } = this.config;
        const p = this.work.position(row, col);
        this.start = { row, col };
        this.data.push({ G: 90 }, { G: 0, Z: round(this.stop), F: jogSpeed });
        this.at = { row, col, z: this.stop };
        const first = { G: 0 };
        for (const axis of ['X', 'Y', 'B']) {
            if (p[axis] !== undefined) {
                first[axis] = round(p[axis]);
                const key = axis.toLowerCase();
                this.box.min[key] = Math.min(this.box.min[key], p[axis]);
                this.box.max[key] = Math.max(this.box.max[key], p[axis]);
            }
        }
        first.F = this.work.isRotate ? MAX_ROTATION_SPEED : jogSpeed;
        this.data.push(first);
        this._emit(0, row, col, this.safe, jogSpeed);
        this.data.push({ M: 3, P: 100 });
    }

    /** Nearest column index that is the same angle, so the work never spins back needlessly */
    near(col) {
        if (!this.work.isRotate || !this.at) return col;
        const { pathCols } = this.work;
        return col + Math.round((this.at.col - col) / pathCols) * pathCols;
    }

    hop(row, rawCol, z) {
        const { jogSpeed, workSpeed, plungeSpeed } = this.config;
        const col = this.near(rawCol);
        if (this.at.z < this.safe) this._emit(0, this.at.row, this.at.col, this.safe, jogSpeed);
        this._emit(0, row, col, this.safe, jogSpeed);
        const above = Math.min(this.safe, this.mounted.clearance(row, rawCol) + 1);
        if (above > z && above < this.safe) this._emit(1, row, col, above, workSpeed);
        this._emit(1, row, col, z, plungeSpeed);
        this.mounted.cut(row, rawCol, z);
        return col;
    }

    line(row, col, z) {
        this._emit(1, row, col, z, this.config.workSpeed);
    }

    finish() {
        const { jogSpeed } = this.config;
        const { row, col } = this.start;
        this._emit(0, this.at.row, this.at.col, this.safe, jogSpeed);
        this._emit(0, row, this.near(col), this.safe, jogSpeed);
        this._emit(0, row, this.at.col, this.stop, jogSpeed);
        this.data.push({ M: 5 });
        if (this.work.isRotate) {
            // same angle, but without the turns that were made, for the next file
            this.data.push({ G: 92, B: round(this.work.position(row, ((col % this.work.pathCols) + this.work.pathCols) % this.work.pathCols).B) });
        }
    }
}

/**
 * Keep only the points needed to follow the surface.
 */
const simplify = (zs) => {
    const keep = [0];
    let start = 0;
    while (start < zs.length - 1) {
        let end = start + 1;
        let low = -Infinity;
        let high = Infinity;
        for (let i = start + 1; i < zs.length; i++) {
            const n = i - start;
            const slope = (zs[i] - zs[start]) / n;
            if (slope < low || slope > high) break;
            end = i;
            low = Math.max(low, (zs[i] - SIMPLIFY_TOLERANCE - zs[start]) / n);
            high = Math.min(high, (zs[i] + SIMPLIFY_TOLERANCE - zs[start]) / n);
        }
        keep.push(end);
        start = end;
    }
    return keep;
};

/**
 * Generate one pass and cut it from `work` (which is changed).
 *
 * The pass only goes where the bit still has something to cut, never below the finished surface
 * (plus allowance), and works down in layers wherever the cut would otherwise be too deep.
 *
 * @param role rough | finish | detail
 */
const generatePass = (work, { role, tool, config }) => {
    const mounted = work.mount(tool, config.allowance || 0);
    const writer = new PassWriter(work, mounted, config);
    const rowPitch = Math.max(1, config.stepOver / work.step);
    const rowStep = Math.ceil(rowPitch);
    const minCut = MIN_CUT[role] || MIN_CUT.finish;
    const stepDown = Math.max(0.05, config.stepDown);
    const isRotary = work instanceof RotaryWork;

    const rows = [];
    for (let row = 0; row < work.rows - 1; row += rowPitch) rows.push(Math.round(row));
    if (rows[rows.length - 1] === work.rows - 1) rows.pop();
    rows.push(work.rows - 1);

    const bites = [0, 0];
    const tooDeep = (row, col, z) => {
        mounted.bite(row, col, z, bites);
        return bites[1] > stepDown * 1.02 || bites[0] > stepDown * MAX_BITE_FACTOR;
    };

    // Longest stretch of air to cut through rather than lift over
    const maxGap = Math.ceil(Math.max(4, config.safetyHeight * 4) / work.pathColStep);

    const runLayer = (limit, onlyWhereDeep) => {
        let forward = true;
        for (const row of rows) {
            // Where does this row need cutting?
            const want = new Uint8Array(work.pathCols);
            const zs = new Float32Array(work.pathCols);
            let any = false;
            for (let col = 0; col < work.pathCols; col++) {
                const floor = mounted.floor(row, col);
                const z = Math.max(floor, limit);
                zs[col] = z;
                if (!onlyWhereDeep || tooDeep(row, col, floor)) {
                    mounted.bite(row, col, z, bites);
                    if (bites[0] > minCut) { want[col] = 1; any = true; }
                }
            }
            if (!any) continue;

            // Split into stretches
            const n = work.pathCols;
            const first = isRotary && writer.at ? ((writer.at.col % n) + n) % n : 0;
            const index = (k) => {
                if (isRotary) return (first + k) % n;
                return forward ? k : n - 1 - k;
            };
            const stretches = [];
            for (let k = 0; k < n; k++) {
                if (want[index(k)]) {
                    const last = stretches[stretches.length - 1];
                    if (last && k - last[1] <= maxGap) last[1] = k; else stretches.push([k, k]);
                }
            }

            for (const [from, to] of stretches) {
                const start = Math.max(0, from - 1);
                // close the circle when going all the way round
                const end = isRotary && start === 0 && to >= n - 2 ? n : Math.min(n - 1, to + 1);
                const startCol = index(start);
                const startZ = zs[startCol];
                let base;
                if (!writer.at) writer.begin(row, startCol);
                const near = writer.near(startCol);
                const dRow = row - writer.at.row;
                const dCol = near - writer.at.col;
                const isNext = writer.at.z < writer.safe && Math.abs(dRow) <= rowStep && Math.abs(dCol) <= rowStep * 2;
                if (isNext) {
                    // step over to the next row without lifting, staying above the surface
                    const steps = Math.max(Math.abs(dRow), Math.abs(dCol), 1);
                    let linkZ = Math.max(writer.at.z, startZ);
                    for (let s = 1; s < steps; s++) {
                        linkZ = Math.max(linkZ, mounted.floor(writer.at.row + Math.round(dRow * s / steps), writer.at.col + Math.round(dCol * s / steps)));
                    }
                    const fromRow = writer.at.row;
                    const fromCol = writer.at.col;
                    if (linkZ > writer.at.z + 1e-4) writer.line(fromRow, fromCol, linkZ);
                    writer.line(row, near, linkZ);
                    for (let s = 1; s <= steps; s++) {
                        mounted.cut(fromRow + Math.round(dRow * s / steps), fromCol + Math.round(dCol * s / steps), linkZ);
                    }
                    if (startZ < linkZ - 1e-4) writer.line(row, near, startZ);
                    mounted.cut(row, startCol, startZ);
                    base = near;
                } else {
                    base = writer.hop(row, startCol, startZ);
                }

                const path = [];
                for (let k = start; k <= end; k++) path.push(zs[index(k)]);
                const direction = isRotary || forward ? 1 : -1;
                for (let k = 1; k < path.length; k++) {
                    const col = index(start + k);
                    mounted.bite(row, col, path[k], bites);
                    if (bites[0] > writer.maxBite) writer.maxBite = bites[0];
                    mounted.cut(row, col, path[k]);
                }
                const points = simplify(path);
                for (let k = 1; k < points.length; k++) {
                    writer.line(row, base + direction * points[k], path[points[k]]);
                }
            }
            forward = !forward;
        }
    };

    const lowest = role === 'rough' ? work.bottom + (config.allowance || 0) : work.bottom;
    for (let depth = stepDown; work.top - depth > lowest + 1e-6; depth += stepDown) {
        runLayer(work.top - depth, role !== 'rough');
    }
    runLayer(-Infinity, false);

    if (writer.at) writer.finish();

    return {
        data: writer.data,
        estimatedTime: writer.time * TIME_FACTOR,
        boundingBox: writer.box,
        maxBite: writer.maxBite,
        isEmpty: writer.data.length === 0
    };
};

export default generatePass;
