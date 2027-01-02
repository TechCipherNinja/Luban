import fs from 'fs';

import { generateRandomPathName } from '../../../shared/lib/random-utils';
import slice from '../../slicer/call-engine';
import { STRIDE } from './RotaryWork';

export const FULL_DETAIL = { finestStep: 0.1, finestRotaryStep: 0.15, maxCells: 1000000 };
// enough to compare bits with each other, and many times faster
export const DRAFT = { finestStep: 0.2, finestRotaryStep: 0.3, maxCells: 250000 };

const toolPathNumber = /"(G|X|Y|Z|B)":\s*(-?[\d.]+(?:e-?\d+)?)/g;

/** Read "X", "Y", "Z", "B" positions of every move, without building an object for each */
const readMoves = (text, visit) => {
    const at = { G: 0, X: 0, Y: 0, Z: 0, B: 0 };
    let position = text.indexOf('"data"');
    while (position >= 0) {
        const open = text.indexOf('{', position);
        if (open < 0) break;
        const close = text.indexOf('}', open);
        const item = text.slice(open, close);
        let isMove = false;
        toolPathNumber.lastIndex = 0;
        let match = toolPathNumber.exec(item);
        while (match) {
            at[match[1]] = Number(match[2]);
            if (match[1] === 'G') isMove = at.G === 0 || at.G === 1;
            match = toolPathNumber.exec(item);
        }
        if (isMove) visit(at);
        position = close;
    }
};

const readHeader = (text) => {
    // everything but the moves
    const start = text.indexOf('"data"');
    const open = text.indexOf('[', start);
    const close = text.lastIndexOf(']');
    return JSON.parse(`${text.slice(0, open)}[]${text.slice(close + 1)}`);
};

const fillGaps = (heights, rows, cols) => {
    for (let i = 0; i < rows; i++) {
        let last = NaN;
        for (let j = 0; j < cols; j++) {
            const c = i * cols + j;
            if (Number.isNaN(heights[c])) heights[c] = last; else last = heights[c];
        }
        last = NaN;
        for (let j = cols - 1; j >= 0; j--) {
            const c = i * cols + j;
            if (Number.isNaN(heights[c])) heights[c] = last; else last = heights[c];
        }
        if (Number.isNaN(last) && i > 0) {
            heights.copyWithin(i * cols, (i - 1) * cols, i * cols);
        }
    }
    for (let i = rows - 2; i >= 0; i--) {
        if (Number.isNaN(heights[i * cols])) heights.copyWithin(i * cols, (i + 1) * cols, (i + 2) * cols);
    }
};

/** Size of the cells the surface is measured in */
export const getGrid = ({ transformation, materials }, detail = FULL_DETAIL) => {
    const isRotate = !!materials.isRotate;
    const width = isRotate ? Math.PI * materials.diameter : Math.abs(transformation.width);
    const finestStep = isRotate ? detail.finestRotaryStep : detail.finestStep;
    const area = width * Math.abs(transformation.height);
    return { isRotate, width, step: Math.max(finestStep, Math.ceil(Math.sqrt(area / detail.maxCells) * 20) / 20) };
};

/**
 * Get the finished surface of a model.
 *
 * The engine follows the model with an infinitely thin bit, so its path is the surface itself,
 * with orientation, scale and rotation handled exactly as in any other tool path.
 */
const traceSurface = async (modelInfo, detail = FULL_DETAIL) => {
    const { width, isRotate, step } = getGrid(modelInfo, detail);

    const toolpathFileName = generateRandomPathName('json');
    const info = {
        ...modelInfo,
        toolParams: { toolDiameter: step / 100, toolAngle: 180, toolShaftDiameter: step / 100 },
        gcodeConfig: {
            ...modelInfo.gcodeConfig,
            sliceMode: 'rotation',
            toolType: 'flat',
            toolExtensionEnabled: false,
            allowance: 0,
            stepDown: 1000,
            stepOver: step,
            fillDensity: 1 / step,
            smoothY: true,
            jogSpeed: 1500,
            workSpeed: 1000,
            plungeSpeed: 1000
        },
        toolpathFileName
    };
    await new Promise((resolve, reject) => {
        slice(
            { headType: info.headType, type: info.type, data: [info], toolPathLength: 1 },
            () => {},
            resolve,
            () => reject(new Error('Unable to read the shape of the model'))
        );
    });

    const file = `${process.env.Tmpdir}/${toolpathFileName}`;
    const text = fs.readFileSync(file, 'utf8');
    fs.unlink(file, () => {});
    const header = readHeader(text);

    let cutting = false;
    const moves = [];
    readMoves(text, (at) => {
        // the way down to the first point and the way back up are not surface
        if (at.G === 1) {
            moves.push(at.X, at.Y, at.Z, at.B);
            cutting = true;
        } else if (cutting) {
            moves.push(NaN, NaN, NaN, NaN);
        }
    });

    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let k = 0; k < moves.length; k += 4) {
        if (moves[k] < x0) x0 = moves[k];
        if (moves[k] > x1) x1 = moves[k];
        if (moves[k + 1] < y0) y0 = moves[k + 1];
        if (moves[k + 1] > y1) y1 = moves[k + 1];
    }
    if (y0 === Infinity) {
        throw new Error('The model is empty');
    }

    const rows = Math.round((y1 - y0) / step) + 1;
    const cols = isRotate ? Math.round(width / step / STRIDE) * STRIDE : Math.round((x1 - x0) / step) + 1;
    const heights = new Float32Array(rows * cols).fill(NaN);
    for (let k = 4; k < moves.length; k += 4) {
        if (Number.isNaN(moves[k]) || Number.isNaN(moves[k - 4])) continue;
        const ya = moves[k - 3];
        const yb = moves[k + 1];
        if (Math.abs(ya - yb) > 1e-6) continue; // step to the next row
        const row = Math.round((ya - y0) / step);
        const a = isRotate ? moves[k - 1] / 360 * cols : (moves[k - 4] - x0) / step;
        const b = isRotate ? moves[k + 3] / 360 * cols : (moves[k] - x0) / step;
        const za = moves[k - 2];
        const zb = moves[k + 2];
        const low = Math.ceil(Math.min(a, b) - 1e-6);
        const high = Math.floor(Math.max(a, b) + 1e-6);
        for (let c = low; c <= high; c++) {
            const z = a === b ? zb : za + (zb - za) * (c - a) / (b - a);
            const col = isRotate ? ((c % cols) + cols) % cols : c;
            const index = row * cols + col;
            if (col >= 0 && col < cols && !(heights[index] >= z)) heights[index] = z;
        }
    }
    fillGaps(heights, rows, cols);

    return { rows, cols, step, x0, y0, b0: 0, heights, header };
};

export default traceSurface;
