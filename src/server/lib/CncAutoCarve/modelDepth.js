import fs from 'fs';

/** Size of an STL model along X, Y and Z */
export const readStlSize = (file) => {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const add = (axis, v) => {
        if (v < min[axis]) min[axis] = v;
        if (v > max[axis]) max[axis] = v;
    };

    const buffer = fs.readFileSync(file);
    const count = buffer.length >= 84 ? buffer.readUInt32LE(80) : 0;
    if (buffer.length >= 84 && buffer.length === 84 + count * 50) {
        for (let i = 0; i < count; i++) {
            for (let k = 0; k < 9; k++) {
                add(k % 3, buffer.readFloatLE(84 + i * 50 + 12 + k * 4));
            }
        }
    } else {
        const vertex = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
        const text = buffer.toString('latin1');
        let match = vertex.exec(text);
        while (match) {
            for (let axis = 0; axis < 3; axis++) add(axis, Number(match[axis + 1]));
            match = vertex.exec(text);
        }
    }
    return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
};

/** How deep a relief is when it keeps the proportions of the model */
export const getNaturalDepth = ({ uploadName, config, transformation, sourceWidth }) => {
    const [x, y, z] = readStlSize(`${process.env.Tmpdir}/${uploadName}`);
    const direction = config?.direction;
    let depth = y; // front, back
    if (direction === 'top' || direction === 'bottom') depth = z;
    if (direction === 'left' || direction === 'right') depth = x;
    return depth * Math.abs(transformation.width) / sourceWidth;
};
