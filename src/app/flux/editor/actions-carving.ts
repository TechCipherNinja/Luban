import { v4 as uuid } from 'uuid';

import { getBitFileName, getShortName, groupByBit } from '../../../shared/lib/cnc-bits';
import { controller } from '../../communication/socket-communication';
import { FILE_STAGING, HEAD_CNC, TOOLPATH_TYPE_SCULPT } from '../../constants';
import { generateModelDefaultConfigs } from '../../models/ModelInfoUtils';
import ToolPath from '../../toolpaths/ToolPath';
import ToolPathGroup from '../../toolpaths/ToolPathGroup';
import { getToolPathType } from '../../toolpaths/utils';
import { baseActions } from './actions-base';
import { createGcodeTask, PER_BIT_TASK, processActions, toGcodeFile } from './actions-process';

/** A bit, see toCncBit */
export interface CncBit {
    definitionId: string;
    name: string;
    type: 'flat' | 'ball' | 'vbit';
    diameter: number;
    angle: number;
    shaftDiameter: number;
    cuttingLength: number;
    stepDown: number;
    stepOver: number;
    workSpeed: number;
    plungeSpeed: number;
    jogSpeed: number;
}

export type CarvingGoal = 'fastest' | 'balanced' | 'cleanest';

export interface CarvingPass {
    role: 'rough' | 'finish' | 'detail';
    estimatedTime: number;
    usesShank: boolean;
    toolParams: { definitionId: string; definitionName: string; toolDiameter: number };
    gcodeConfig: { stepOver: number; stepDown: number; workSpeed: number; autoCarve: object };
}

export interface CarvingPlan {
    passes: CarvingPass[];
    score: { missed: number };
    depth: number;
    targetDepth: number;
    compared: { bits: string[]; estimatedTime: number; missed: number; isChosen: boolean }[];
}

interface CarvingOptions {
    bits: CncBit[];
    goal: CarvingGoal;
    targetDepth: number | null; // null: the real depth of the model
    coreDiameter: number;
}

const ROLE_NAMES = { rough: 'Roughing', finish: 'Finishing', detail: 'Detail' };

/** Send a task to the server and wait for it */
const runTask = async (type: string, task, commit: (task) => void, onProgress?: (progress: number) => void) => {
    return new Promise<any>((resolve) => {
        const progressListener = (payload) => onProgress && onProgress(payload.progress);
        const listener = (result) => {
            if (result.taskId !== task.taskId) return;
            controller.off(`taskCompleted:${type}`, listener);
            controller.off(`taskProgress:${type}`, progressListener);
            resolve(result);
        };
        controller.on(`taskCompleted:${type}`, listener);
        onProgress && controller.on(`taskProgress:${type}`, progressListener);
        commit(task);
    });
};

/** The 3D model that the Auto button works on: the selected one, or the only one */
export const getCarvingModel = (modelGroup) => {
    const isSculpt = (model) => model.visible && getToolPathType([model])[0] === TOOLPATH_TYPE_SCULPT;
    const selected = modelGroup.getSelectedModelArray().filter(isSculpt);
    if (selected.length) {
        return selected.length === 1 ? selected[0] : null;
    }
    const all = modelGroup.getModels().filter(isSculpt);
    return all.length === 1 ? all[0] : null;
};

const createCarvingToolPath = (state, model, { gcodeConfig, toolParams = {}, name = 'Auto' }) => {
    const { materials, origin, modelGroup } = state;
    const { gcodeConfig: defaults } = generateModelDefaultConfigs(HEAD_CNC, model.sourceType, model.mode, materials.isRotate);
    return new ToolPath({
        name,
        baseName: model.resource.originalFile.name,
        modelMode: model.mode,
        headType: HEAD_CNC,
        type: TOOLPATH_TYPE_SCULPT,
        visibleModelIDs: [model.modelID],
        modelGroup,
        gcodeConfig: { ...defaults, ...gcodeConfig },
        toolParams,
        materials,
        origin
    });
};

export const carvingActions = {
    /**
     * Find the best passes for a model. Changes nothing.
     */
    planCarving: (model, options: CarvingOptions, onProgress) => async (dispatch, getState): Promise<CarvingPlan> => {
        const { activeMachine } = getState().machine;
        const { bits, goal, targetDepth, coreDiameter } = options;
        const toolPath = createCarvingToolPath(getState()[HEAD_CNC], model, {
            gcodeConfig: { targetDepth, autoCarve: { coreDiameter } }
        });
        const [modelInfo] = toolPath.getSelectModelsAndToolPathInfo();
        const { result } = await runTask('planCarving', {
            taskId: uuid(),
            headType: HEAD_CNC,
            data: {
                modelInfo: { ...modelInfo, restPasses: [], identifier: activeMachine?.identifier, laserPointOnMode: 'switch_mode' },
                bits,
                goal
            }
        }, (task) => controller.commitPlanCarving(task), onProgress);
        if (!result || result.error) {
            throw new Error(result?.error || 'Failed');
        }
        return result;
    },

    /**
     * Turn a plan into tool paths. Replaces the passes of an earlier plan for the same model, and
     * hides its other tool paths, because they would carve the same surface again.
     */
    applyCarvingPlan: (model, plan: CarvingPlan) => async (dispatch, getState) => {
        const state = getState()[HEAD_CNC];
        const toolPathGroup = state.toolPathGroup as ToolPathGroup;
        const earlier = toolPathGroup.toolPaths
            .filter(toolPath => toolPath.gcodeConfig.autoCarve && toolPath.modelMap.has(model.modelID))
            .map(toolPath => toolPath.id);
        if (earlier.length) {
            dispatch(processActions.deleteToolPath(HEAD_CNC, earlier));
        }

        for (const toolPath of toolPathGroup.toolPaths) {
            if (toolPath.visible && toolPath.modelMap.has(model.modelID)) {
                dispatch(processActions.updateToolPath(HEAD_CNC, toolPath.id, { visible: false, check: false }));
            }
        }

        const planId = uuid();
        const { autoPreviewEnabled } = getState()[HEAD_CNC];
        for (const [index, pass] of plan.passes.entries()) {
            const toolPath = createCarvingToolPath(state, model, {
                name: `${index + 1} ${ROLE_NAMES[pass.role]} - ${getShortName(pass.toolParams.definitionName)}`,
                gcodeConfig: {
                    ...pass.gcodeConfig,
                    targetDepth: plan.targetDepth,
                    autoCarve: { ...pass.gcodeConfig.autoCarve, planId }
                },
                toolParams: pass.toolParams
            });
            // one preview for all of them, below
            dispatch(baseActions.updateState(HEAD_CNC, { autoPreviewEnabled: false }));
            dispatch(processActions.saveToolPath(HEAD_CNC, toolPath.getState()));
        }
        dispatch(baseActions.updateState(HEAD_CNC, { autoPreviewEnabled, needToPreview: true, isChangedAfterGcodeGenerating: true }));
        toolPathGroup.selectToolPathById(null);
        await dispatch(processActions.preview(HEAD_CNC));
    },

    /**
     * G-code for the tool paths of one bit, as a file in the temporary folder.
     */
    generateGcodeForBit: (index: number) => async (dispatch, getState) => {
        const { toolPathGroup, modelGroup } = getState()[HEAD_CNC];
        const group = groupByBit(toolPathGroup.getCommitGenerateGcodeInfos() || [])[index];
        if (!group) {
            throw new Error('The toolpaths are not ready.');
        }
        group[0].thumbnail = toolPathGroup.thumbnail;
        const task = dispatch(createGcodeTask(HEAD_CNC, group));
        task.taskId = `${PER_BIT_TASK}${uuid()}`;
        const result = await runTask('generateGcode', task, (t) => controller.commitGcodeTask(t));
        if (result.taskStatus === 'failed') {
            throw new Error('The G-code could not be generated.');
        }
        const model = modelGroup.getModel(group[0].visibleModelIDs[0]);
        const name = getBitFileName(model?.modelName || group[0].baseName, index, getShortName(group[0].toolParams.definitionName) || 'bit');
        return toGcodeFile(result.gcodeFile, name);
    },

    /**
     * Save one numbered file for each bit, in a folder the user picks.
     *
     * @returns the folder, or null when cancelled
     */
    exportGcodePerBit: () => async (dispatch, getState): Promise<string | null> => {
        const { toolPathGroup } = getState()[HEAD_CNC];
        const fs = window.require('fs');
        const path = window.require('path');
        const { app, dialog, getCurrentWindow } = window.require('@electron/remote');
        const { canceled, filePaths } = await dialog.showOpenDialog(getCurrentWindow(), {
            title: 'Choose a folder for the files',
            defaultPath: app.getPath('downloads'),
            properties: ['openDirectory', 'createDirectory']
        });
        if (canceled || !filePaths.length) {
            return null;
        }
        const count = groupByBit(toolPathGroup.getCommitGenerateGcodeInfos() || []).length;
        for (let index = 0; index < count; index++) {
            const gcodeFile = await dispatch(carvingActions.generateGcodeForBit(index));
            fs.copyFileSync(
                `${app.getPath('userData')}${FILE_STAGING}/${gcodeFile.uploadName}`,
                path.join(filePaths[0], gcodeFile.renderGcodeFileName)
            );
        }
        return filePaths[0];
    }
};
