import { test } from 'tape';
import {
    applyPressureAdvance, applyTower, getAdvanceFileName, getAdvanceValues, getFlowFileName, getTowerFileName, getTowerTemperatures,
    parseCalibrationName, restorePressureAdvance
} from '../src/shared/lib/calibration';

test('tower temperatures', (t) => {
    t.same(getTowerTemperatures(230, 215, 5), [230, 225, 220, 215]);
    t.same(getTowerTemperatures(200, 210, 10), [200, 210]);
    t.throws(() => getTowerTemperatures(230, 213, 5));
    t.throws(() => getTowerTemperatures(200, 200, 5));
    t.throws(() => getTowerTemperatures(320, 300, 5));
    t.throws(() => getTowerTemperatures(300, 150, 5));
    t.end();
});

test('names round-trip', (t) => {
    t.same(parseCalibrationName(getTowerFileName(230, 215, 5)), { type: 'temperature', values: [230, 225, 220, 215], blockHeight: 10 });
    t.same(parseCalibrationName(getFlowFileName(-10)), { type: 'flow', percent: -10 });
    t.same(parseCalibrationName(getFlowFileName(0)), { type: 'flow', percent: 0 });
    t.equal(parseCalibrationName('bracket.stl'), null);
    t.same(parseCalibrationName('TempTower999to100by5.stl'), { type: 'invalid' });
    t.same(parseCalibrationName('TempTower2301955.stl'), { type: 'invalid' });
    [getTowerFileName(230, 215, 5), getFlowFileName(-10)].forEach(name => t.ok(/^[A-Za-z0-9]+\.stl$/.test(name)));
    t.end();
});

test('tower G-code', (t) => {
    const layer = (n, z, extra = '') => `;LAYER:${n}\nG0 X1 Y1 Z${z + 1}\nG1 Z${z}\n${extra}G1 X5 E1\n`;
    const gcode = `T0\nM109 S215\n${layer(0, 0.3, 'M104 S210\n')}${layer(1, 1)}${layer(2, 1.2)}${layer(3, 11)}${layer(4, 11.2, 'M104 S200\n')}M104 S0\n`;
    const out = applyTower(gcode, { type: 'temperature', values: [230, 220], blockHeight: 10 }).split('\n');
    t.same(out.filter(l => /^M10[49]/.test(l)), ['M109 S215', 'M104 S210', 'M104 S230', 'M104 S220', 'M104 S0']);
    t.equal(out[out.indexOf('M104 S230') - 2], ';LAYER:2');
    t.equal(out[out.indexOf('M104 S220') - 2], ';LAYER:4');
    t.throws(() => applyTower(gcode.replace(';LAYER:3\n', ';LAYER:3\nT1\n'), { type: 'temperature', values: [230, 220], blockHeight: 10 }));
    t.throws(() => applyTower(gcode, { type: 'temperature', values: [230, 220, 210], blockHeight: 10 }));
    t.end();
});

test('pressure advance', (t) => {
    t.same(getAdvanceValues(0, 0.03, 0.01), [0, 0.01, 0.02, 0.03]);
    t.same(getAdvanceValues(0.02, 0.035, 0.005), [0.02, 0.025, 0.03, 0.035]);
    t.throws(() => getAdvanceValues(0, 0.4, 0.05));
    t.throws(() => getAdvanceValues(0.05, 0.01, 0.01));
    t.throws(() => getAdvanceValues(0, 0.05, 0.02));
    t.same(parseCalibrationName(getAdvanceFileName(0, 0.08, 0.01)).values, [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08]);
    t.ok(/^[A-Za-z0-9]+\.stl$/.test(getAdvanceFileName(0, 0.08, 0.005)));

    const gcode = 'T0\n;LAYER_COUNT:2\n;LAYER:0\nG1 Z0.3\nM104 S210\n;LAYER:1\nG1 Z1.2\n;LAYER:2\nG1 Z9.2\nM104 S0\n';
    const tower = applyTower(gcode, { type: 'advance', values: [0, 0.01], blockHeight: 8 });
    t.same(tower.split('\n').filter(l => /^M/.test(l)), ['M104 S210', 'M900 K0', 'M900 K0.01', 'M104 S0']);

    t.equal(applyPressureAdvance(gcode, [0, 0]), gcode);
    const both = applyPressureAdvance(gcode, [0.04, 0.5]);
    t.ok(both.includes('M900 T0 K0.04\nM900 T1 K0.2\n;LAYER:0\n'));
    t.ok(applyPressureAdvance(gcode, [0, 0.03]).includes('M900 T1 K0.03\n;LAYER:0'));
    t.notOk(applyPressureAdvance(gcode, [0, 0.03]).includes('T0 K'));
    t.ok(restorePressureAdvance(both, [0, 1], 0.02).endsWith('M104 S0\nM900 T0 K0.02\nM900 T1 K0.02\n'));
    t.end();
});
