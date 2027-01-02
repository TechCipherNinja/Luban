import FlatWork from './FlatWork';
import RotaryWork from './RotaryWork';
import generatePass from './generatePass';
import traceSurface, { DRAFT, getGrid } from './traceSurface';

// Time to swap a bit and set the work height again. Only used to decide, never shown.
const BIT_CHANGE_TIME = 300;
// Wood left behind that is big enough to see
const VISIBLE = 0.15;

/**
 * Ridge height left between rows of a ball bit, and how much more unfinished detail than the best
 * possible plan is acceptable (part of the surface).
 */
const GOALS = {
    fastest: { ridge: 0.05, tolerance: 0.05 },
    balanced: { ridge: 0.02, tolerance: 0.015 },
    cleanest: { ridge: 0.008, tolerance: 0.004 }
};

const ROUGHING_ALLOWANCE = 0.4;

const describeTool = ({ toolParams, gcodeConfig }) => ({
    type: gcodeConfig.toolType,
    diameter: toolParams.toolDiameter,
    angle: toolParams.toolAngle,
    shaftDiameter: toolParams.toolShaftDiameter,
    cuttingLength: gcodeConfig.autoCarve?.cuttingLength
});

const runPass = (work, { toolParams, gcodeConfig }) => generatePass(work, {
    role: gcodeConfig.autoCarve?.role || 'finish',
    tool: describeTool({ toolParams, gcodeConfig }),
    config: gcodeConfig
});

const createWork = (surface, modelInfo) => {
    const { materials, gcodeConfig } = modelInfo;
    return materials.isRotate
        ? new RotaryWork(surface, materials.diameter, (gcodeConfig.autoCarve?.coreDiameter || 0) / 2)
        : new FlatWork(surface);
};

const surfaceKey = (modelInfo) => JSON.stringify([
    modelInfo.uploadName, modelInfo.transformation, modelInfo.config, modelInfo.materials,
    modelInfo.gcodeConfig.targetDepth, modelInfo.gcodeConfig.autoCarve?.coreDiameter
]);

const measure = (work) => {
    let missed = 0;
    let count = 0;
    let sum = 0;
    let gouged = 0;
    for (const d of work.leftovers()) {
        count++;
        if (d > VISIBLE) missed++;
        if (d < -0.1) gouged++;
        sum += Math.abs(d);
    }
    return { missed: missed / count, gouged: gouged / count, average: sum / count };
};

/** Whether a tool path is one of ours. The engine still makes all the others. */
export const isAutoCarve = (modelInfo) => {
    const { gcodeConfig, type } = modelInfo;
    return !!gcodeConfig?.autoCarve && type === 'sculpt' && gcodeConfig.sliceMode !== 'linkage';
};

/**
 * Generates tool paths, remembering the state of the wood after each pass, because every pass
 * has to know what the passes before it have cut.
 */
export class AutoCarver {
    surfaces = new Map();

    works = new Map();

    async getSurface(modelInfo) {
        const key = surfaceKey(modelInfo);
        if (!this.surfaces.has(key)) {
            this.surfaces.set(key, traceSurface(modelInfo));
        }
        return { key, surface: await this.surfaces.get(key) };
    }

    /**
     * @returns content of a tool path file
     */
    async generate(modelInfo) {
        const { key, surface } = await this.getSurface(modelInfo);
        const passes = [...(modelInfo.restPasses || []), modelInfo];

        let work = null;
        let result = null;
        let path = key;
        for (const pass of passes) {
            path += JSON.stringify([pass.toolParams, pass.gcodeConfig]);
            if (this.works.has(path)) {
                ({ work, result } = this.works.get(path));
            } else {
                work = work ? work.clone() : createWork(surface, modelInfo);
                result = runPass(work, pass);
                this.works.set(path, { work, result });
            }
        }

        if (result.isEmpty) {
            throw new Error('Nothing left to cut');
        }
        return {
            ...surface.header,
            estimatedTime: result.estimatedTime,
            boundingBox: result.boundingBox,
            data: result.data
        };
    }

    /**
     * Try the bits on the real model and pick the plan that suits the goal.
     *
     * @param bits [{ definitionId, name, type, diameter, angle, shaftDiameter, cuttingLength,
     *     stepDown, stepOver, workSpeed, plungeSpeed, jogSpeed }]
     */
    async plan({ modelInfo, bits, goal = 'balanced' }, onProgress = () => {}) {
        const { ridge, tolerance } = GOALS[goal];
        const surface = await traceSurface(modelInfo, DRAFT);
        const blank = createWork(surface, modelInfo);
        const { step: fullStep } = getGrid(modelInfo);
        const depth = blank.top - blank.bottom;
        onProgress(0.15);

        const toPass = (bit, role) => {
            let { stepOver } = bit;
            let allowance = 0;
            if (role === 'rough') {
                allowance = Math.min(ROUGHING_ALLOWANCE, bit.diameter / 4);
            } else if (bit.type === 'ball') {
                stepOver = Math.sqrt(4 * ridge * bit.diameter);
            }
            stepOver = Math.max(0.1, Math.round(stepOver * 100) / 100);
            return {
                toolParams: {
                    definitionId: bit.definitionId,
                    definitionName: bit.name,
                    toolDiameter: bit.diameter,
                    toolAngle: bit.angle,
                    toolShaftDiameter: bit.shaftDiameter
                },
                gcodeConfig: {
                    ...modelInfo.gcodeConfig,
                    sliceMode: 'rotation',
                    toolType: bit.type,
                    allowance,
                    stepOver,
                    stepDown: bit.stepDown,
                    workSpeed: bit.workSpeed,
                    plungeSpeed: bit.plungeSpeed,
                    jogSpeed: bit.jogSpeed,
                    autoCarve: { ...modelInfo.gcodeConfig.autoCarve, role, cuttingLength: bit.cuttingLength }
                }
            };
        };

        const flats = bits.filter(b => b.type === 'flat').sort((a, b) => b.diameter - a.diameter);
        const balls = bits.filter(b => b.type === 'ball').sort((a, b) => b.diameter - a.diameter);
        const points = bits.filter(b => b.type === 'vbit').sort((a, b) => b.angle - a.angle);
        if (!flats.length) throw new Error('NoRoughingBit');
        if (!balls.length && !points.length) throw new Error('NoFinishingBit');

        const plans = [];
        const extend = (branch, bit, role) => {
            const pass = toPass(bit, role);
            const work = branch.work.clone();
            const result = runPass(work, pass);
            if (result.isEmpty) return null;
            // rows closer together than the draft can show
            const estimatedTime = result.estimatedTime * Math.max(1, surface.step / Math.max(fullStep, pass.gcodeConfig.stepOver));
            const next = {
                work,
                time: branch.time + estimatedTime + BIT_CHANGE_TIME,
                passes: [...branch.passes, { ...pass, role, estimatedTime, maxBite: result.maxBite, usesShank: bit.cuttingLength < depth }],
                score: measure(work)
            };
            if (role !== 'rough') plans.push(next);
            return next;
        };

        // The fastest roughing bit
        const roughs = flats.map((bit) => extend({ work: blank, time: 0, passes: [] }, bit, 'rough')).filter(Boolean);
        onProgress(0.35);
        if (!roughs.length) throw new Error('NothingToCut');
        roughs.sort((a, b) => a.time - b.time);
        const rough = roughs[0];

        // One finishing bit, or a big one followed by smaller ones where it couldn't reach
        const finishers = balls.length ? balls : points.slice(0, 1);
        const finished = [];
        finishers.forEach((bit, i) => {
            const branch = extend(rough, bit, 'finish');
            if (branch) finished.push({ branch, bit });
            onProgress(0.35 + 0.35 * (i + 1) / finishers.length);
        });
        if (finished.length > 1) {
            for (const bit of finishers.filter(b => b.diameter < finished[0].bit.diameter)) {
                const branch = extend(finished[0].branch, bit, 'detail');
                if (branch) finished.push({ branch, bit });
            }
        }
        onProgress(0.8);
        if (balls.length && points.length && goal === 'cleanest') {
            // Fine detail with the V-bit, after the best of the plans so far. It takes hours.
            const best = [...finished].sort((a, b) => a.branch.score.missed - b.branch.score.missed)[0];
            extend(best.branch, points[0], 'detail');
        }
        onProgress(0.95);

        const best = Math.min(...plans.map(p => p.score.missed));
        const chosen = plans.filter(p => p.score.missed <= best + tolerance).sort((a, b) => a.time - b.time)[0];

        return {
            passes: chosen.passes,
            score: chosen.score,
            depth,
            compared: plans.map(p => ({
                bits: p.passes.map(v => v.toolParams.definitionName),
                estimatedTime: p.passes.reduce((t, v) => t + v.estimatedTime, 0),
                missed: p.score.missed,
                isChosen: p === chosen
            }))
        };
    }
}
