import { Checkbox, Progress, Radio } from 'antd';
import { uniq } from 'lodash';
import React, { useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { getShortName, toCncBit } from '../../../../../shared/lib/cnc-bits';
import { HEAD_CNC } from '../../../../constants';
import { actions as editorActions } from '../../../../flux/editor';
import { CarvingGoal, CarvingPlan, CncBit, getCarvingModel } from '../../../../flux/editor/actions-carving';
import { RootState } from '../../../../flux/index.def';
import i18n from '../../../../lib/i18n';
import log from '../../../../lib/log';
import { editorStore } from '../../../../store/local-storage';
import { NumberInput as Input } from '../../../components/Input';
import Select from '../../../components/Select';
import { renderModal } from '../../../utils';

const STORE_KEY = 'cncAutoCarve';
const DEFAULT_MATERIAL = 'Basswood';
const DEFAULT_CORE_DIAMETER = 4;

const ROLE_LABELS = { rough: 'Roughing', finish: 'Finishing', detail: 'Detail' };

const PROBLEMS = {
    NoRoughingBit: 'Pick at least one flat bit for roughing.',
    NoFinishingBit: 'Pick at least one ball bit or V-bit for finishing.',
    NothingToCut: 'There is nothing to carve at this depth.',
};

const formatTime = (seconds: number) => {
    const minutes = Math.max(1, Math.round(seconds / 60));
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

interface AutoCarveModalProps {
    onClose: () => void;
}

interface Remembered {
    material?: string;
    goal?: CarvingGoal;
    coreDiameter?: number;
    missing?: string[]; // names of bits the user doesn't have
    cuttingLengths?: { [name: string]: number };
}

const AutoCarveModal: React.FC<AutoCarveModalProps> = ({ onClose }) => {
    const dispatch = useDispatch();
    const { toolDefinitions, modelGroup, materials } = useSelector((state: RootState) => state[HEAD_CNC]);
    const model = getCarvingModel(modelGroup);

    const remembered: Remembered = useMemo(() => editorStore.get(STORE_KEY) || {}, []);
    const categories: string[] = useMemo(() => {
        return uniq(toolDefinitions.filter(d => toCncBit(d)).map(d => d.category));
    }, [toolDefinitions]);

    const [material, setMaterial] = useState(() => (
        [remembered.material, DEFAULT_MATERIAL].find(name => categories.includes(name)) || categories[0]
    ));
    const [goal, setGoal] = useState<CarvingGoal>(remembered.goal || 'balanced');
    const [missing, setMissing] = useState<string[]>(remembered.missing || []);
    const [cuttingLengths, setCuttingLengths] = useState(remembered.cuttingLengths || {});
    const [coreDiameter, setCoreDiameter] = useState(remembered.coreDiameter ?? DEFAULT_CORE_DIAMETER);
    const [keepDepth, setKeepDepth] = useState(true);
    const [depth, setDepth] = useState(5);

    const [plan, setPlan] = useState<CarvingPlan | null>(null);
    const [progress, setProgress] = useState<number | null>(null);
    const [problem, setProblem] = useState('');

    const bits: CncBit[] = toolDefinitions
        .filter(d => d.category === material)
        .map(d => toCncBit(d, cuttingLengths[d.name]))
        .filter(Boolean);
    const isPlanning = progress !== null;

    // Any change makes the plan out of date
    const change = (setter) => (value) => {
        setPlan(null);
        setProblem('');
        setter(value);
    };

    const onPlan = async () => {
        setPlan(null);
        setProblem('');
        setProgress(0);
        editorStore.set(STORE_KEY, { material, goal, coreDiameter, missing, cuttingLengths });
        try {
            setPlan(await dispatch(editorActions.planCarving(model, {
                bits: bits.filter(bit => !missing.includes(bit.name)),
                goal,
                targetDepth: keepDepth || materials.isRotate ? null : depth,
                coreDiameter
            }, setProgress)) as unknown as CarvingPlan);
        } catch (e) {
            log.error(e);
            setProblem(PROBLEMS[e.message] || 'The passes could not be planned. Check that the model fits the material.');
        }
        setProgress(null);
    };

    const onApply = () => {
        dispatch(editorActions.applyCarvingPlan(model, plan));
        onClose();
    };

    const total = plan ? plan.passes.reduce((sum, pass) => sum + pass.estimatedTime, 0) : 0;

    return renderModal({
        title: i18n._('Auto Toolpaths'),
        renderBody: () => (
            <div style={{ width: '520px' }}>
                {!model && (
                    <div className="margin-bottom-8">
                        {i18n._('Select one 3D model (STL) to carve, then open this again.')}
                    </div>
                )}
                <div className="sm-flex justify-space-between align-center">
                    <span>{i18n._('Material')}</span>
                    <Select
                        size="large"
                        disabled={isPlanning}
                        options={categories.map(name => ({ value: name, label: i18n._(name) }))}
                        value={material}
                        onChange={(option) => change(setMaterial)(option.value)}
                    />
                </div>

                <div className="margin-top-12 sm-flex justify-space-between">
                    <span>{i18n._('Bits you have')}</span>
                    <span>{i18n._('Cutting length')}</span>
                </div>
                {bits.map(bit => (
                    <div key={bit.definitionId} className="sm-flex justify-space-between align-center margin-top-4">
                        <Checkbox
                            checked={!missing.includes(bit.name)}
                            disabled={isPlanning}
                            onChange={(event) => change(setMissing)(
                                event.target.checked ? missing.filter(name => name !== bit.name) : [...missing, bit.name]
                            )}
                        >
                            {i18n._(bit.name)}
                        </Checkbox>
                        <Input
                            suffix="mm"
                            disabled={isPlanning}
                            value={bit.cuttingLength}
                            min={1}
                            max={60}
                            onChange={(value) => change(setCuttingLengths)({ ...cuttingLengths, [bit.name]: value })}
                        />
                    </div>
                ))}

                <div className="margin-top-12">
                    <Radio.Group value={goal} disabled={isPlanning} onChange={(event) => change(setGoal)(event.target.value)}>
                        <Radio value="fastest">{i18n._('Fastest')}</Radio>
                        <Radio value="balanced">{i18n._('Balanced')}</Radio>
                        <Radio value="cleanest">{i18n._('Cleanest')}</Radio>
                    </Radio.Group>
                </div>

                {materials.isRotate ? (
                    <div className="sm-flex justify-space-between align-center margin-top-12">
                        <span>{i18n._('Thinnest the piece may get, so it stays attached')}</span>
                        <Input suffix="mm" disabled={isPlanning} value={coreDiameter} min={0} max={materials.diameter} onChange={change(setCoreDiameter)} />
                    </div>
                ) : (
                    <div className="sm-flex justify-space-between align-center margin-top-12">
                        <Checkbox checked={keepDepth} disabled={isPlanning} onChange={(event) => change(setKeepDepth)(event.target.checked)}>
                            {i18n._('Keep the real depth of the model')}
                        </Checkbox>
                        {!keepDepth && <Input suffix="mm" disabled={isPlanning} value={depth} min={0.1} max={100} onChange={change(setDepth)} />}
                    </div>
                )}

                {isPlanning && <Progress className="margin-top-12" percent={Math.round(progress * 100)} />}
                {problem && <div className="color-red-1 margin-top-12">{i18n._(problem)}</div>}

                {plan && (
                    <div className="margin-top-12 border-default-grey-1 border-radius-8 padding-vertical-8 padding-horizontal-16">
                        {plan.passes.map((pass, index) => (
                            <div key={pass.toolParams.definitionId + pass.role} className="sm-flex justify-space-between">
                                <span>{`${index + 1}. ${i18n._(ROLE_LABELS[pass.role])}: ${getShortName(i18n._(pass.toolParams.definitionName))}`}</span>
                                <span>{`~${formatTime(pass.estimatedTime)}`}</span>
                            </div>
                        ))}
                        <div className="sm-flex justify-space-between margin-top-4">
                            <b>{i18n._('Total, without changing bits')}</b>
                            <b>{`~${formatTime(total)}`}</b>
                        </div>
                        <div className="margin-top-4">
                            {`${i18n._('Deepest cut:')} ${plan.depth.toFixed(1)} mm. ${plan.compared.length} ${i18n._('combinations compared.')}`}
                        </div>
                        {plan.passes.some(pass => pass.usesShank) && (
                            <div className="color-red-1 margin-top-4">
                                {i18n._('This is deeper than the cutting length of a bit. Its shank may rub against steep walls.')}
                            </div>
                        )}
                    </div>
                )}
            </div>
        ),
        actions: [
            { name: i18n._('key-Modal/Common-Cancel'), onClick: onClose },
            {
                name: i18n._(plan ? 'Plan again' : 'Plan'),
                isPrimary: !plan,
                disabled: !model || isPlanning,
                onClick: onPlan
            },
            ...(plan ? [{ name: i18n._('Create Toolpaths'), isPrimary: true, isAutoWidth: true, onClick: onApply }] : [])
        ],
        onClose
    });
};

export default AutoCarveModal;
