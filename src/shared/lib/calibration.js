/**
 * Calibration prints: temperature tower, pressure advance tower and flow test.
 *
 * What a model needs at slicing time is encoded in its file name, so it survives
 * saving and reopening a project:
 *
 *   TempTower230to190by5.stl   first block 230°C, last block 190°C, 5°C per block
 *   AdvanceTower0to80by10.stl  K from 0 to 0.080 in steps of 0.010
 *   FlowTestMinus10.stl        printed with 10% less flow (Plus10: 10% more)
 *
 * Letters and digits only: uploading strips other characters from file names.
 */
export const TOWER_BASE_HEIGHT = 1;
export const TOWER_BLOCK_HEIGHT = 10;
export const ADVANCE_BLOCK_HEIGHT = 8;
export const TOWER_MAX_BLOCKS = 12;

export const MIN_TEMPERATURE = 150;
export const MAX_TEMPERATURE = 300;

// Upper limit for K. A J1 user reported stuttering at 0.4; normal values are 0.02 to 0.035.
export const MAX_PRESSURE_ADVANCE = 0.2;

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

export function getTowerHeight(values, blockHeight = TOWER_BLOCK_HEIGHT) {
    return TOWER_BASE_HEIGHT + values.length * blockHeight;
}

/**
 * List of K values from bottom to top. Worked out in thousandths to avoid rounding errors.
 */
export function getAdvanceValues(start, end, step) {
    const [from, to, by] = [start, end, step].map(value => Math.round(Number(value) * 1000));
    if (![from, to, by].every(Number.isFinite)) {
        throw new Error('Enter a number for every value.');
    }
    if (from < 0 || to > MAX_PRESSURE_ADVANCE * 1000) {
        throw new Error(`Pressure advance must be between 0 and ${MAX_PRESSURE_ADVANCE}.`);
    }
    if (by < 1) {
        throw new Error('The step must be at least 0.001.');
    }
    if (to <= from || (to - from) % by !== 0) {
        throw new Error('The end must be above the start, and the range must divide evenly by the step.');
    }
    const count = (to - from) / by + 1;
    if (count > TOWER_MAX_BLOCKS) {
        throw new Error(`That needs ${count} blocks; the most is ${TOWER_MAX_BLOCKS}. Use a larger step or a smaller range.`);
    }
    return Array.from({ length: count }, (_, i) => (from + by * i) / 1000);
}

export function getAdvanceFileName(start, end, step) {
    const [from, to, by] = [start, end, step].map(value => Math.round(value * 1000));
    return `AdvanceTower${from}to${to}by${by}.stl`;
}

export function getTowerFileName(start, end, step) {
    return `TempTower${start}to${end}by${step}.stl`;
}

export function getFlowFileName(percent) {
    return `FlowTest${percent < 0 ? 'Minus' : 'Plus'}${Math.abs(percent)}.stl`;
}

/**
 * @returns {{ type: 'temperature' | 'advance', values: number[], blockHeight: number } | { type: 'flow', percent: number } | { type: 'invalid' } | null}
 *     'invalid' is a calibration model whose values can't be read
 */
export function parseCalibrationName(name) {
    const base = String(name || '').split(/[\\/]/).pop();

    const tower = base.match(/^TempTower(\d+)to(\d+)by(\d+)(?!\d)/);
    if (tower) {
        try {
            return {
                type: 'temperature',
                values: getTowerTemperatures(Number(tower[1]), Number(tower[2]), Number(tower[3])),
                blockHeight: TOWER_BLOCK_HEIGHT,
            };
        } catch (e) {
            return { type: 'invalid' };
        }
    }

    const advance = base.match(/^AdvanceTower(\d+)to(\d+)by(\d+)(?!\d)/);
    if (advance) {
        try {
            const [from, to, by] = advance.slice(1, 4).map(value => Number(value) / 1000);
            return { type: 'advance', values: getAdvanceValues(from, to, by), blockHeight: ADVANCE_BLOCK_HEIGHT };
        } catch (e) {
            return { type: 'invalid' };
        }
    }

    const flow = base.match(/^FlowTest(Minus|Plus)(\d{1,2})(?!\d)/);
    if (flow) {
        const value = Number(flow[2]);
        return { type: 'flow', percent: flow[1] === 'Minus' && value ? -value : value };
    }
    return /^(TempTower|AdvanceTower|FlowTest)\d/.test(base) ? { type: 'invalid' } : null;
}

/**
 * Rewrite sliced G-code so that each block of the tower prints with its own value.
 *
 * Expects a print that uses a single extruder after the first layer; throws otherwise,
 * because standby/heat-up commands would then fight with the block temperatures.
 *
 * @param {string} gcode
 * @param {{ type: 'temperature' | 'advance', values: number[], blockHeight: number }} tower
 */
export function applyTower(gcode, { type, values, blockHeight }) {
    const isTemperature = type === 'temperature';
    const lines = gcode.split('\n');
    const layerStarts = [];
    lines.forEach((line, index) => {
        if (/^;LAYER:-?\d+/.test(line)) {
            layerStarts.push(index);
        }
    });
    if (layerStarts.length < 2) {
        throw new Error('No layers found in the sliced tower.');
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
    let applied = 0;

    layerStarts.forEach((start, i) => {
        const end = i + 1 < layerStarts.length ? layerStarts[i + 1] : lines.length;
        const z = layerHeights[i];
        const isAboveBase = Number.isFinite(z) && z > TOWER_BASE_HEIGHT + 0.01;
        const block = isAboveBase
            ? Math.min(values.length - 1, Math.floor((z - TOWER_BASE_HEIGHT - 0.01) / blockHeight))
            : -1;

        output.push(lines[start]);
        if (block > currentBlock) {
            currentBlock = block;
            applied++;
            output.push(`;Calibration: ${values[block]}${isTemperature ? 'C' : ''}`);
            output.push(isTemperature ? `M104 S${values[block]}` : `M900 K${values[block]}`);
        }

        for (let n = start + 1; n < end; n++) {
            const line = lines[n];
            if (i > 0 && /^T\d/.test(line)) {
                throw new Error('The tower must be printed with one extruder only.');
            }
            const heat = isTemperature && line.match(/^M10[49]\b[^;]*S([\d.]+)/);
            // Drop the slicer's own temperature changes, but keep "heater off" at the end
            const isOverridden = currentBlock >= 0 && heat && Number(heat[1]) > 0;
            if (!isOverridden) {
                output.push(line);
            }
        }
    });

    if (applied !== values.length) {
        throw new Error('The sliced tower is not tall enough for all of its values.');
    }
    return output.join('\n');
}

/**
 * Set pressure advance before the first layer.
 *
 * @param {string} gcode
 * @param {number[]} values K by extruder; 0 leaves that extruder alone
 */
export function applyPressureAdvance(gcode, values) {
    const commands = values
        .map((k, extruder) => (k > 0 ? `M900 T${extruder} K${Math.min(k, MAX_PRESSURE_ADVANCE)}` : ''))
        .filter(Boolean);
    const match = gcode.match(/^;LAYER:-?\d+/m);
    if (!commands.length || !match) {
        return gcode;
    }
    return `${gcode.slice(0, match.index)}${commands.join('\n')}\n${gcode.slice(match.index)}`;
}

/**
 * The machine remembers K until it is switched off, so put its default back after the print.
 */
export function restorePressureAdvance(gcode, extruders, machineDefault) {
    const commands = extruders.map(extruder => `M900 T${extruder} K${machineDefault}`);
    return `${gcode.replace(/\n*$/, '\n')}${commands.join('\n')}\n`;
}
