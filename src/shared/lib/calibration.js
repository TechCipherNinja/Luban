/**
 * Calibration prints: temperature tower and flow test.
 *
 * What a model needs at slicing time is encoded in its file name, so it survives
 * saving and reopening a project:
 *
 *   TempTower230to190by5.stl   first block 230°C, last block 190°C, 5°C per block
 *   FlowTestMinus10.stl        printed with 10% less flow (Plus10: 10% more)
 *
 * Letters and digits only: uploading strips other characters from file names.
 */
export const TOWER_BASE_HEIGHT = 1;
export const TOWER_BLOCK_HEIGHT = 10;
export const TOWER_MAX_BLOCKS = 12;

export const MIN_TEMPERATURE = 150;
export const MAX_TEMPERATURE = 300;

export const FLOW_COARSE = [-20, -15, -10, -5, 0, 5, 10, 15, 20];
export const FLOW_FINE = [-4, -3, -2, -1, 0, 1, 2, 3, 4];

/**
 * List of block temperatures from bottom to top. Throws a readable Error if the
 * range can't be printed.
 */
export function getTowerTemperatures(start, end, step) {
    if (![start, end, step].every(Number.isInteger)) {
        throw new Error('Temperatures must be whole numbers.');
    }
    if (Math.min(start, end) < MIN_TEMPERATURE || Math.max(start, end) > MAX_TEMPERATURE) {
        throw new Error(`Temperatures must be between ${MIN_TEMPERATURE} and ${MAX_TEMPERATURE}°C.`);
    }
    if (step < 1) {
        throw new Error('The step must be at least 1°C.');
    }
    const span = Math.abs(start - end);
    if (span === 0 || span % step !== 0) {
        throw new Error('The temperature range must divide evenly by the step.');
    }
    const count = span / step + 1;
    if (count > TOWER_MAX_BLOCKS) {
        throw new Error(`That needs ${count} blocks; the most is ${TOWER_MAX_BLOCKS}. Use a larger step or a smaller range.`);
    }
    const direction = start > end ? -1 : 1;
    return Array.from({ length: count }, (_, i) => start + direction * step * i);
}

export function getTowerHeight(temperatures) {
    return TOWER_BASE_HEIGHT + temperatures.length * TOWER_BLOCK_HEIGHT;
}

export function getTowerFileName(start, end, step) {
    return `TempTower${start}to${end}by${step}.stl`;
}

export function getFlowFileName(percent) {
    return `FlowTest${percent < 0 ? 'Minus' : 'Plus'}${Math.abs(percent)}.stl`;
}

/**
 * @returns {{ type: 'temperature', temperatures: number[] } | { type: 'flow', percent: number } | { type: 'invalid' } | null}
 *     'invalid' is a calibration model whose values can't be read
 */
export function parseCalibrationName(name) {
    const base = String(name || '').split(/[\\/]/).pop();

    const tower = base.match(/^TempTower(\d+)to(\d+)by(\d+)(?!\d)/);
    if (tower) {
        try {
            return { type: 'temperature', temperatures: getTowerTemperatures(Number(tower[1]), Number(tower[2]), Number(tower[3])) };
        } catch (e) {
            return { type: 'invalid' };
        }
    }

    const flow = base.match(/^FlowTest(Minus|Plus)(\d{1,2})(?!\d)/);
    if (flow) {
        const value = Number(flow[2]);
        return { type: 'flow', percent: flow[1] === 'Minus' && value ? -value : value };
    }
    return /^(TempTower|FlowTest)\d/.test(base) ? { type: 'invalid' } : null;
}

/**
 * Rewrite sliced G-code so that each block of the tower prints at its own temperature.
 *
 * Expects a print that uses a single extruder after the first layer; throws otherwise,
 * because standby/heat-up commands would then fight with the block temperatures.
 */
export function applyTowerTemperatures(gcode, temperatures) {
    const lines = gcode.split('\n');
    const layerStarts = [];
    lines.forEach((line, index) => {
        if (/^;LAYER:-?\d+/.test(line)) {
            layerStarts.push(index);
        }
    });
    if (layerStarts.length < 2) {
        throw new Error('No layers found in the sliced temperature tower.');
    }

    // Absolute height of every layer: the lowest Z it moves to (higher ones are Z hops)
    const layerHeights = layerStarts.map((start, i) => {
        const end = i + 1 < layerStarts.length ? layerStarts[i + 1] : lines.length;
        let z = Infinity;
        for (let n = start; n < end; n++) {
            const match = lines[n].match(/^G[01]\s[^;]*Z(-?[\d.]+)/);
            if (match) {
                z = Math.min(z, Number(match[1]));
            }
        }
        return z;
    });

    const output = lines.slice(0, layerStarts[0]);
    let currentBlock = -1;
    const applied = [];

    layerStarts.forEach((start, i) => {
        const end = i + 1 < layerStarts.length ? layerStarts[i + 1] : lines.length;
        const z = layerHeights[i];
        const isAboveBase = Number.isFinite(z) && z > TOWER_BASE_HEIGHT + 0.01;
        const block = isAboveBase
            ? Math.min(temperatures.length - 1, Math.floor((z - TOWER_BASE_HEIGHT - 0.01) / TOWER_BLOCK_HEIGHT))
            : -1;

        output.push(lines[start]);
        if (block > currentBlock) {
            currentBlock = block;
            applied.push(temperatures[block]);
            output.push(`;Calibration: ${temperatures[block]}C`);
            output.push(`M104 S${temperatures[block]}`);
        }

        for (let n = start + 1; n < end; n++) {
            const line = lines[n];
            if (i > 0 && /^T\d/.test(line)) {
                throw new Error('The temperature tower must be printed with one extruder only.');
            }
            const heat = line.match(/^M10[49]\b[^;]*S([\d.]+)/);
            // Drop the slicer's own temperature changes, but keep "heater off" at the end
            const isOverridden = currentBlock >= 0 && heat && Number(heat[1]) > 0;
            if (!isOverridden) {
                output.push(line);
            }
        }
    });

    if (applied.length !== temperatures.length) {
        throw new Error('The sliced tower is not tall enough for all of its temperatures.');
    }
    return output.join('\n');
}
