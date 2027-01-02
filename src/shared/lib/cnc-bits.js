/**
 * CNC bits, as the Auto button sees them.
 */

// Snapmaker's 3.175 mm set: 12 mm for the flat bits, 17 mm for the ball bit. The 4 mm set isn't published.
const DEFAULT_CUTTING_LENGTH = 12;
const BALL_3_CUTTING_LENGTH = 17;

/**
 * Shape and size that the name of a bit gives, or null.
 *
 * A few of the profiles that come with Luban contradict their own name, for instance a ball bit
 * saved as a flat one. The names match what is written on the bits.
 */
export const describeByName = (name = '') => {
    const diameter = Number(/mill\s*(\d+(?:\.\d+)?)/i.exec(name)?.[1]) || undefined;
    if (/v-?\s?bit/i.test(name)) return { type: 'vbit' };
    if (/ball/i.test(name)) return { type: 'ball', diameter };
    if (/flat end mill/i.test(name)) return { type: 'flat', diameter };
    return null;
};

/**
 * Correct built-in profiles that contradict their own name. Profiles made by the user are left alone.
 */
export const correctCncDefinition = (definition) => {
    const byName = describeByName(definition?.name);
    const { settings } = definition || {};
    if (!byName || !settings?.tool_type || definition.isDefault === false) {
        return definition;
    }
    settings.tool_type.default_value = byName.type;
    // a small difference is a measured bit, not a mistake
    if (byName.diameter && settings.diameter && Math.abs(settings.diameter.default_value / byName.diameter - 1) > 0.2) {
        settings.diameter.default_value = byName.diameter;
    }
    return definition;
};

export const toCncBit = (definition, cuttingLength) => {
    const value = (key) => definition.settings?.[key]?.default_value;
    const type = value('tool_type');
    if (!['flat', 'ball', 'vbit'].includes(type) || !(value('diameter') > 0)) {
        return null;
    }
    return {
        definitionId: definition.definitionId,
        name: definition.name,
        type,
        diameter: Number(value('diameter')),
        angle: Number(value('angle')) || 30,
        shaftDiameter: Number(value('shaft_diameter')) || Number(value('diameter')),
        cuttingLength: cuttingLength || (type === 'ball' && Number(value('diameter')) === 3.175 ? BALL_3_CUTTING_LENGTH : DEFAULT_CUTTING_LENGTH),
        stepDown: Number(value('step_down')) || 0.5,
        stepOver: Number(value('step_over')) || 0.5,
        workSpeed: Number(value('work_speed')) || 300,
        plungeSpeed: Number(value('plunge_speed')) || 200,
        jogSpeed: Number(value('jog_speed')) || 1500
    };
};

/** "Ball End Mill 2mm Cutting 4mm Shank" is long for a list: "Ball End Mill 2mm" */
export const getShortName = (name = '') => name.replace(/\s+cutting\s.*$/i, '');

const sameBit = (a, b) => a.toolParams.definitionId === b.toolParams.definitionId
    && a.toolParams.toolDiameter === b.toolParams.toolDiameter;

/**
 * Split tool paths wherever the bit has to be changed.
 */
export const groupByBit = (toolPaths) => {
    const groups = [];
    for (const toolPath of toolPaths) {
        const last = groups[groups.length - 1];
        if (last && sameBit(last[0], toolPath)) {
            last.push(toolPath);
        } else {
            groups.push([toolPath]);
        }
    }
    return groups;
};

/** Name of the file for one bit, such as "lion_1_Flat_End_Mill_4.cnc" */
export const getBitFileName = (modelName, index, bitName) => {
    const clean = (text) => text.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^\p{L}\p{N}.]+/gu, '_').replace(/^_+|_+$/g, '');
    return `${clean(modelName).slice(0, 60) || 'carving'}_${index + 1}_${bitName.replace(/[^\p{L}\p{N}.]+/gu, '_')}.cnc`;
};
