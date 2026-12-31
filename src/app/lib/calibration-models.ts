import {
    ADVANCE_BLOCK_HEIGHT, getAdvanceFileName, getAdvanceValues, getFlowFileName, getTowerFileName, getTowerHeight,
    getTowerTemperatures, TOWER_BASE_HEIGHT, TOWER_BLOCK_HEIGHT
} from '../../shared/lib/calibration';

type Point = [number, number, number];
type Triangle = [Point, Point, Point];

/**
 * Prism made by extruding a convex outline, given counter-clockwise, along the third axis.
 */
function prism(outline: Array<[number, number]>, from: number, to: number, place: (u: number, v: number, w: number) => Point): Triangle[] {
    const triangles: Triangle[] = [];
    const low = outline.map(([u, v]) => place(u, v, from));
    const high = outline.map(([u, v]) => place(u, v, to));
    for (let i = 1; i < outline.length - 1; i++) {
        triangles.push([low[0], low[i + 1], low[i]]);
        triangles.push([high[0], high[i], high[i + 1]]);
    }
    for (let i = 0; i < outline.length; i++) {
        const j = (i + 1) % outline.length;
        triangles.push([low[i], low[j], high[j]]);
        triangles.push([low[i], high[j], high[i]]);
    }
    return triangles;
}

function box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Triangle[] {
    return prism([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], z0, z1, (x, y, z) => [x, y, z]);
}

// Characters as [x0, x1, y0, y1] bars on a 4 x 7 cell, seven-segment style
const STROKE = 1;
const CHAR_WIDTH = 4;
const CHAR_GAP = 1.2;
const BARS: { [name: string]: [number, number, number, number] } = {
    top: [0, 4, 6, 7],
    middle: [0, 4, 3, 4],
    bottom: [0, 4, 0, 1],
    topLeft: [0, STROKE, 3, 7],
    topRight: [4 - STROKE, 4, 3, 7],
    bottomLeft: [0, STROKE, 0, 4],
    bottomRight: [4 - STROKE, 4, 0, 4],
    plus: [1.5, 2.5, 1.5, 5.5],
    dot: [1.4, 2.6, 0, 1.2],
};
const CHARACTERS: { [char: string]: string[] } = {
    0: ['top', 'bottom', 'topLeft', 'topRight', 'bottomLeft', 'bottomRight'],
    1: ['topRight', 'bottomRight'],
    2: ['top', 'middle', 'bottom', 'topRight', 'bottomLeft'],
    3: ['top', 'middle', 'bottom', 'topRight', 'bottomRight'],
    4: ['middle', 'topLeft', 'topRight', 'bottomRight'],
    5: ['top', 'middle', 'bottom', 'topLeft', 'bottomRight'],
    6: ['top', 'middle', 'bottom', 'topLeft', 'bottomLeft', 'bottomRight'],
    7: ['top', 'topRight', 'bottomRight'],
    8: ['top', 'middle', 'bottom', 'topLeft', 'topRight', 'bottomLeft', 'bottomRight'],
    9: ['top', 'middle', 'bottom', 'topLeft', 'topRight', 'bottomRight'],
    '-': ['middle'],
    '+': ['middle', 'plus'],
    '.': ['dot'],
};

function textWidth(text: string): number {
    return text.length * CHAR_WIDTH + (text.length - 1) * CHAR_GAP;
}

function textBars(text: string): Array<[number, number, number, number]> {
    const bars: Array<[number, number, number, number]> = [];
    text.split('').forEach((char, index) => {
        const offset = index * (CHAR_WIDTH + CHAR_GAP);
        for (const name of CHARACTERS[char]) {
            const [x0, x1, y0, y1] = BARS[name];
            bars.push([x0 + offset, x1 + offset, y0, y1]);
        }
    });
    return bars;
}

function toBinaryStl(triangles: Triangle[]): ArrayBuffer {
    const buffer = new ArrayBuffer(84 + triangles.length * 50);
    const view = new DataView(buffer);
    view.setUint32(80, triangles.length, true);
    let offset = 84;
    for (const [a, b, c] of triangles) {
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const length = Math.hypot(normal[0], normal[1], normal[2]) || 1;
        for (const value of [...normal.map(n => n / length), ...a, ...b, ...c]) {
            view.setFloat32(offset, value, true);
            offset += 4;
        }
        offset += 2;
    }
    return buffer;
}

/**
 * Two posts joined by a bridge in every block: the gap shows stringing, the
 * underside of the bridge shows sagging, and the wing is a 45 degree overhang.
 */
export function buildTemperatureTower(start: number, end: number, step: number): ArrayBuffer {
    const temperatures: number[] = getTowerTemperatures(start, end, step);
    const height = getTowerHeight(temperatures);

    const triangles = [
        ...box(-4, 52, -5, 15, 0, TOWER_BASE_HEIGHT),
        ...box(0, 18, 0, 10, TOWER_BASE_HEIGHT / 2, height),
        ...box(36, 42, 0, 10, TOWER_BASE_HEIGHT / 2, height),
    ];

    temperatures.forEach((temperature, index) => {
        const z = TOWER_BASE_HEIGHT + index * TOWER_BLOCK_HEIGHT;
        triangles.push(...box(17, 37, 1, 9, z + 8.6, z + TOWER_BLOCK_HEIGHT));
        // viewed from the front (-Y), so the outline is in X and Z
        triangles.push(...prism(
            [[41.5, z + 2.5], [41.5, z + 9], [48, z + 9]], 1, 9,
            (x, zz, y) => [x, y, zz]
        ));

        const text = String(temperature);
        const left = (18 - textWidth(text)) / 2;
        for (const [x0, x1, y0, y1] of textBars(text)) {
            triangles.push(...box(left + x0, left + x1, -0.6, 0.5, z + 1.5 + y0, z + 1.5 + y1));
        }
    });
    return toBinaryStl(triangles);
}

/**
 * Thin-walled ring with a sharp nose: bulges, gaps and rounding at the corners show
 * whether the pressure advance of a block is too low or too high.
 */
export function buildAdvanceTower(start: number, end: number, step: number): ArrayBuffer {
    const values: number[] = getAdvanceValues(start, end, step);
    const height = getTowerHeight(values, ADVANCE_BLOCK_HEIGHT);
    const thickness = 1.6;

    const outer: Array<[number, number]> = [[0, 0], [55, 0], [80, 20], [55, 40], [0, 40]];
    // Same outline moved inwards by the wall thickness
    const inner = outer.map((point, i): [number, number] => {
        const previous = outer[(i + outer.length - 1) % outer.length];
        const next = outer[(i + 1) % outer.length];
        const normal = (a: [number, number], b: [number, number]) => {
            const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
            return [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
        };
        const n1 = normal(previous, point);
        const n2 = normal(point, next);
        const scale = thickness / (1 + n1[0] * n2[0] + n1[1] * n2[1]);
        return [point[0] + (n1[0] + n2[0]) * scale, point[1] + (n1[1] + n2[1]) * scale];
    });

    const triangles = prism(
        [[-4, -5], [57, -5], [87, 20], [57, 45], [-4, 45]], 0, TOWER_BASE_HEIGHT,
        (x, y, z) => [x, y, z]
    );
    const bottom = TOWER_BASE_HEIGHT / 2;
    outer.forEach((_, i) => {
        const j = (i + 1) % outer.length;
        const at = ([x, y]: [number, number], z: number): Point => [x, y, z];
        const quad = (a: Point, b: Point, c: Point, d: Point) => triangles.push([a, b, c], [a, c, d]);
        quad(at(outer[i], bottom), at(outer[j], bottom), at(outer[j], height), at(outer[i], height));
        quad(at(inner[j], bottom), at(inner[i], bottom), at(inner[i], height), at(inner[j], height));
        quad(at(outer[i], height), at(outer[j], height), at(inner[j], height), at(inner[i], height));
        quad(at(outer[j], bottom), at(outer[i], bottom), at(inner[i], bottom), at(inner[j], bottom));
    });

    const textScale = 0.8;
    values.forEach((value, index) => {
        const z = TOWER_BASE_HEIGHT + index * ADVANCE_BLOCK_HEIGHT + 1.2;
        for (const [x0, x1, y0, y1] of textBars(String(value))) {
            triangles.push(...box(14 + x0 * textScale, 14 + x1 * textScale, -0.6, 0.5, z + y0 * textScale, z + y1 * textScale));
        }
    });
    return toBinaryStl(triangles);
}

/**
 * Flat patch with its flow change on a tab in front of it.
 */
export function buildFlowPatch(percent: number): ArrayBuffer {
    const triangles = [
        ...box(0, 28, 0, 28, 0, 1.6),
        ...box(3, 25, -11, 0.5, 0, 0.8),
    ];
    const text = percent > 0 ? `+${percent}` : String(percent);
    const left = (28 - textWidth(text)) / 2;
    for (const [x0, x1, y0, y1] of textBars(text)) {
        triangles.push(...box(left + x0, left + x1, -9 + y0, -9 + y1, 0.6, 1.4));
    }
    return toBinaryStl(triangles);
}

export function createTemperatureTowerFile(start: number, end: number, step: number): File {
    return new File([buildTemperatureTower(start, end, step)], getTowerFileName(start, end, step));
}

export function createAdvanceTowerFile(start: number, end: number, step: number): File {
    return new File([buildAdvanceTower(start, end, step)], getAdvanceFileName(start, end, step));
}

export function createFlowTestFiles(percents: number[]): File[] {
    return percents.map(percent => new File([buildFlowPatch(percent)], getFlowFileName(percent)));
}
