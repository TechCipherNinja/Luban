import { test } from 'tape';
import { correctCncDefinition, describeByName, getBitFileName, groupByBit, toCncBit } from '../src/shared/lib/cnc-bits';
import FlatWork from '../src/server/lib/CncAutoCarve/FlatWork';
import generatePass from '../src/server/lib/CncAutoCarve/generatePass';
import RotaryWork from '../src/server/lib/CncAutoCarve/RotaryWork';

const FLAT = { type: 'flat', diameter: 4, angle: 30, shaftDiameter: 4, cuttingLength: 12 };
const BALL = { type: 'ball', diameter: 2, angle: 30, shaftDiameter: 4, cuttingLength: 12 };
const config = (other) => ({
    stepDown: 2, stepOver: 2, workSpeed: 900, plungeSpeed: 200, jogSpeed: 1500, safetyHeight: 2, stopHeight: 10, allowance: 0, ...other
});

// 30 x 30 mm, 6 mm deep, with a round boss and a 3 mm wide slot that only the ball bit fits
const STEP = 0.2;
const createFlat = () => {
    const n = 151;
    const heights = new Float32Array(n * n);
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            const x = j * STEP - 15;
            const y = i * STEP - 15;
            heights[i * n + j] = Math.hypot(x, y) < 10 && Math.abs(x) > 1.5 ? -1 : -6;
        }
    }
    return new FlatWork({ rows: n, cols: n, step: STEP, x0: -15, y0: -15, heights });
};

const lowest = (work) => Math.min(...work.leftovers());
const leftover = (work) => { let n = 0; let all = 0; for (const d of work.leftovers()) { all++; if (d > 0.15) n++; } return n / all; };

test('flat bed: roughing keeps its allowance, finishing never cuts into the model', (t) => {
    const work = createFlat();
    const rough = generatePass(work, { role: 'rough', tool: FLAT, config: config({ allowance: 0.4 }) });
    t.ok(lowest(work) > 0.39, 'allowance is left everywhere');
    t.ok(rough.maxBite <= 2.01, 'never deeper than the step down');
    const before = leftover(work);

    const finish = generatePass(work, { role: 'finish', tool: BALL, config: config({ stepDown: 1, stepOver: 0.4 }) });
    t.ok(lowest(work) > -0.01, 'nothing is cut too deep');
    t.ok(leftover(work) < before / 3, 'most of the surface is finished');
    t.ok(finish.maxBite <= 3.01);

    const again = generatePass(work, { role: 'finish', tool: BALL, config: config({ stepDown: 1, stepOver: 0.4 }) });
    t.ok(again.isEmpty || again.estimatedTime < finish.estimatedTime / 20, 'a second identical pass has nothing to do');
    t.end();
});

test('flat bed: a finishing pass without roughing still goes down in layers', (t) => {
    const work = createFlat();
    const finish = generatePass(work, { role: 'finish', tool: FLAT, config: config() });
    const first = finish.data.find(d => d.G === 1 && d.Z < 0);
    t.equal(first.Z, -2);
    t.ok(finish.maxBite <= 6);
    t.ok(lowest(work) > -0.01);
    t.end();
});

test('fast moves only happen above the wood', (t) => {
    const work = createFlat();
    let z = Infinity;
    for (const role of ['rough', 'detail']) {
        const { data } = generatePass(work, { role, tool: role === 'rough' ? FLAT : BALL, config: config({ allowance: role === 'rough' ? 0.4 : 0, stepDown: 1 }) });
        t.ok(data.every(d => {
            const isSafe = d.G !== 0 || (d.X === undefined && d.Y === undefined) || (d.Z === undefined ? z : d.Z) >= 2;
            if (d.Z !== undefined) z = d.Z;
            return isSafe;
        }), role);
    }
    t.end();
});

test('rotary: square bar', (t) => {
    const rows = 101;
    const step = 0.3;
    const diameter = 30;
    const cols = Math.round(Math.PI * diameter / step / 2) * 2;
    const heights = new Float32Array(rows * cols);
    for (let i = 0; i < rows; i++) {
        for (let j = 0; j < cols; j++) {
            const a = j * 2 * Math.PI / cols;
            heights[i * cols + j] = i > 90 ? 0 : 8 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
        }
    }
    const work = new RotaryWork({ rows, cols, step, y0: -15, b0: 0, heights }, diameter, 2);
    const rough = generatePass(work, { role: 'rough', tool: FLAT, config: config({ allowance: 0.4 }) });
    t.ok(lowest(work) > 0.3);
    t.equal(rough.boundingBox.min.x, 0);
    const finish = generatePass(work, { role: 'finish', tool: BALL, config: config({ stepDown: 1, stepOver: 0.4 }) });
    t.ok(lowest(work) > -0.05, 'nothing is cut too deep');
    t.ok(Math.min(...finish.data.filter(d => d.Z !== undefined).map(d => d.Z)) >= 2, 'the core is kept');
    let b = 0;
    let z = 0;
    let fastest = 0;
    for (const d of finish.data.filter(v => v.G === 0 || v.G === 1)) {
        const turned = d.B === undefined ? 0 : Math.abs(d.B - b);
        const moved = Math.hypot(turned, d.Z === undefined ? 0 : d.Z - z, d.Y === undefined ? 0 : 0.4);
        if (d.G === 1 && moved) fastest = Math.max(fastest, turned / moved * d.F);
        b = d.B === undefined ? b : d.B;
        z = d.Z === undefined ? z : d.Z;
    }
    t.ok(fastest < 2410, 'not faster than the module can turn');
    t.equal(finish.data[finish.data.length - 1].G, 92);
    t.end();
});

const definition = (name, type, diameter, other = {}) => ({
    definitionId: name, name, isDefault: true, settings: { tool_type: { default_value: type }, diameter: { default_value: diameter } }, ...other
});

test('bit profiles', (t) => {
    t.same(describeByName('3-flute Flat End Mill 4mm Cutting 3.175mm Shank'), { type: 'flat', diameter: 4 });
    t.same(describeByName('Flat End Mill 3.175'), { type: 'flat', diameter: 3.175 });
    t.same(describeByName('Carving V-Bit 4'), { type: 'vbit' });
    t.equal(describeByName('My bit'), null);
    const fixed = correctCncDefinition(definition('Ball End Mill 3.175', 'flat', 3.175));
    t.equal(fixed.settings.tool_type.default_value, 'ball');
    t.equal(correctCncDefinition(definition('Flat End Mill 1.5', 'flat', 3.175)).settings.diameter.default_value, 1.5);
    t.equal(correctCncDefinition(definition('Flat End Mill 4', 'flat', 3.9)).settings.diameter.default_value, 3.9);
    t.equal(correctCncDefinition(definition('Ball End Mill 2', 'flat', 2, { isDefault: false })).settings.tool_type.default_value, 'flat');
    t.equal(toCncBit(definition('x', 'drill', 2)), null);
    t.end();
});

test('one file for each bit', (t) => {
    const path = (id, definitionId) => ({ id, toolParams: { definitionId, toolDiameter: 4 } });
    t.same(groupByBit([path(1, 'a'), path(2, 'a'), path(3, 'b'), path(4, 'a')]).map(g => g.map(p => p.id)), [[1, 2], [3], [4]]);
    t.equal(getBitFileName('Löwe & co.stl', 0, 'Flat End Mill 3.175'), 'Löwe_co_1_Flat_End_Mill_3.175.cnc');
    t.end();
});
