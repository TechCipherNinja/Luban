import { Radio } from 'antd';
import { find } from 'lodash';
import React, { useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import {
    ADVANCE_BLOCK_HEIGHT, FLOW_COARSE, FLOW_FINE, getAdvanceValues, getTowerHeight, getTowerTemperatures, MAX_PRESSURE_ADVANCE, MIN_TEMPERATURE
} from '../../../../shared/lib/calibration';
import { LEFT_EXTRUDER_MAP_NUMBER, RIGHT_EXTRUDER_MAP_NUMBER } from '../../../constants';
import { isDualExtruder } from '../../../constants/machines';
import { RootState } from '../../../flux/index.def';
import { actions as printingActions } from '../../../flux/printing';
import { createAdvanceTowerFile, createFlowTestFiles, createTemperatureTowerFile } from '../../../lib/calibration-models';
import i18n from '../../../lib/i18n';
import log from '../../../lib/log';
import { SnapmakerArtisanMachine, SnapmakerJ1Machine } from '../../../machines';
import PrimeTowerModel from '../../../models/PrimeTowerModel';
import { NumberInput as Input } from '../../components/Input';
import { renderModal } from '../../utils';

enum TestType {
    Temperature = 'temperature',
    FlowCoarse = 'flow-coarse',
    FlowFine = 'flow-fine',
    Advance = 'advance',
}

interface CalibrationModalProps {
    onClose: () => void;
}

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
    <div className="sm-flex justify-space-between align-center margin-top-12">
        <span>{label}</span>
        {children}
    </div>
);

const CalibrationModal: React.FC<CalibrationModalProps> = ({ onClose }) => {
    const dispatch = useDispatch();
    const { materialDefinitions, defaultMaterialId, defaultMaterialIdRight, modelGroup } = useSelector((state: RootState) => state.printing);
    const { series, size, toolHead } = useSelector((state: RootState) => state.machine);
    const isDual = isDualExtruder(toolHead.printingToolhead);
    const isArtisanOrJ1 = [SnapmakerArtisanMachine.identifier, SnapmakerJ1Machine.identifier].includes(series);
    const maxTemperature = isArtisanOrJ1 ? 300 : 260;

    const [type, setType] = useState(TestType.Temperature);
    const [extruder, setExtruder] = useState(LEFT_EXTRUDER_MAP_NUMBER);
    const [creating, setCreating] = useState(false);
    const [createError, setCreateError] = useState('');

    const material = find(materialDefinitions, {
        definitionId: extruder === LEFT_EXTRUDER_MAP_NUMBER ? defaultMaterialId : defaultMaterialIdRight,
    });
    const printTemperature = Math.round(Number(material?.settings?.material_print_temperature?.default_value) / 5) * 5 || 210;
    const flow = Number(material?.settings?.material_flow?.default_value) || 100;

    const [start, setStart] = useState(Math.min(printTemperature + 15, maxTemperature));
    const [end, setEnd] = useState(Math.max(printTemperature - 20, MIN_TEMPERATURE));
    const [step, setStep] = useState(5);

    const [advanceStart, setAdvanceStart] = useState(0);
    const [advanceEnd, setAdvanceEnd] = useState(0.08);
    const [advanceStep, setAdvanceStep] = useState(0.01);

    const isTemperature = type === TestType.Temperature;
    const isAdvance = type === TestType.Advance;
    const percents = type === TestType.FlowCoarse ? FLOW_COARSE : FLOW_FINE;

    let problem = '';
    let summary = '';
    if (isTemperature) {
        try {
            const temperatures = getTowerTemperatures(start, end, step);
            const height = getTowerHeight(temperatures);
            summary = `${temperatures.length} blocks, ${height} mm tall. ${start}°C is at the bottom, ${end}°C at the top.`;
            if (height > size.z) {
                problem = 'The tower is taller than this machine can print.';
            }
        } catch (e) {
            problem = e.message;
        }
    } else if (isAdvance) {
        try {
            const values = getAdvanceValues(advanceStart, advanceEnd, advanceStep);
            const height = getTowerHeight(values, ADVANCE_BLOCK_HEIGHT);
            summary = `${values.length} blocks, ${height} mm tall. ${advanceStart} is at the bottom, ${advanceEnd} at the top.`;
            if (height > size.z) {
                problem = 'The tower is taller than this machine can print.';
            }
        } catch (e) {
            problem = e.message;
        }
    } else {
        summary = `9 patches, from ${percents[0]}% to +${percents[percents.length - 1]}% of the current flow (${flow}%).`;
    }

    const existing = modelGroup.models.filter(model => !(model instanceof PrimeTowerModel)).length;

    const onCreate = async () => {
        setCreating(true);
        setCreateError('');
        try {
            let files;
            if (isTemperature) {
                files = [createTemperatureTowerFile(start, end, step)];
            } else if (isAdvance) {
                files = [createAdvanceTowerFile(advanceStart, advanceEnd, advanceStep)];
            } else {
                files = createFlowTestFiles(percents);
            }
            await dispatch(printingActions.loadCalibrationModels(files, extruder));
            onClose();
        } catch (e) {
            log.error(e);
            setCreateError('The calibration models could not be created.');
            setCreating(false);
        }
    };

    return renderModal({
        title: i18n._('Calibration'),
        renderBody: () => (
            <div className="width-432">
                <Radio.Group value={type} onChange={(event) => setType(event.target.value)}>
                    <Radio value={TestType.Temperature}>{i18n._('Temperature tower')}</Radio>
                    <Radio value={TestType.FlowCoarse}>{i18n._('Flow, step 1')}</Radio>
                    <Radio value={TestType.FlowFine}>{i18n._('Flow, step 2')}</Radio>
                    {isArtisanOrJ1 && <Radio value={TestType.Advance}>{i18n._('Pressure advance')}</Radio>}
                </Radio.Group>

                {isDual && (
                    <Row label={i18n._('Extruder')}>
                        <Radio.Group value={extruder} onChange={(event) => setExtruder(event.target.value)}>
                            <Radio value={LEFT_EXTRUDER_MAP_NUMBER}>{i18n._('Left')}</Radio>
                            <Radio value={RIGHT_EXTRUDER_MAP_NUMBER}>{i18n._('Right')}</Radio>
                        </Radio.Group>
                    </Row>
                )}
                <Row label={i18n._('Material')}>
                    <span>{material?.name}</span>
                </Row>

                {isTemperature && (
                    <>
                        <Row label={i18n._('Bottom temperature')}>
                            <Input suffix="°C" value={start} min={MIN_TEMPERATURE} max={maxTemperature} decimalPlaces={0} onChange={setStart} />
                        </Row>
                        <Row label={i18n._('Top temperature')}>
                            <Input suffix="°C" value={end} min={MIN_TEMPERATURE} max={maxTemperature} decimalPlaces={0} onChange={setEnd} />
                        </Row>
                        <Row label={i18n._('Change per block')}>
                            <Input suffix="°C" value={step} min={1} max={50} decimalPlaces={0} onChange={setStep} />
                        </Row>
                    </>
                )}

                {isAdvance && (
                    <>
                        <Row label={i18n._('Bottom value')}>
                            <Input value={advanceStart} min={0} max={MAX_PRESSURE_ADVANCE} onChange={setAdvanceStart} />
                        </Row>
                        <Row label={i18n._('Top value')}>
                            <Input value={advanceEnd} min={0} max={MAX_PRESSURE_ADVANCE} onChange={setAdvanceEnd} />
                        </Row>
                        <Row label={i18n._('Change per block')}>
                            <Input value={advanceStep} min={0.001} max={0.1} onChange={setAdvanceStep} />
                        </Row>
                    </>
                )}

                <div className="margin-top-16">
                    {problem || createError
                        ? <span className="color-red-1">{i18n._(problem || createError)}</span>
                        : summary}
                </div>
                <div className="margin-top-8">
                    {isTemperature && i18n._('Pick the block with the cleanest bridge, overhang and least stringing, then set that temperature in the material settings.')}
                    {isAdvance && i18n._('Look at the corners, mainly the sharp nose. Too low: corners bulge. Too high: gaps or thin lines around the corners. Pick the sharpest block and enter its number as Pressure Advance (K) in the material settings, under Flow. Stop the print if the extruder clicks or the head stutters.')}
                    {!isTemperature && !isAdvance && i18n._('Pick the patch with the smoothest top. New flow = current flow × (100 + number on the patch) ÷ 100. Set it in the material settings; after step 1, run step 2 to fine-tune.')}
                </div>
                {existing > 0 && (
                    <div className="margin-top-8">
                        {i18n._('This replaces the models on the plate. Press Undo twice to bring them back.')}
                    </div>
                )}
            </div>
        ),
        actions: [
            {
                name: i18n._('key-Modal/Common-Cancel'),
                onClick: onClose,
            },
            {
                name: i18n._('Create'),
                isPrimary: true,
                disabled: creating || !!problem,
                onClick: onCreate,
            },
        ],
        onClose,
    });
};

export default CalibrationModal;
