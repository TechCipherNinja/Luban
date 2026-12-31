import { test } from 'tape';
import { applyTowerTemperatures, getFlowFileName, getTowerFileName, getTowerTemperatures, parseCalibrationName } from '../src/shared/lib/calibration';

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
    t.same(parseCalibrationName(getTowerFileName(230, 215, 5)), { type: 'temperature', temperatures: [230, 225, 220, 215] });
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
    const out = applyTowerTemperatures(gcode, [230, 220]).split('\n');
    t.same(out.filter(l => /^M10[49]/.test(l)), ['M109 S215', 'M104 S210', 'M104 S230', 'M104 S220', 'M104 S0']);
    t.equal(out[out.indexOf('M104 S230') - 2], ';LAYER:2');
    t.equal(out[out.indexOf('M104 S220') - 2], ';LAYER:4');
    t.throws(() => applyTowerTemperatures(gcode.replace(';LAYER:3\n', ';LAYER:3\nT1\n'), [230, 220]));
    t.throws(() => applyTowerTemperatures(gcode, [230, 220, 210]));
    t.end();
});
