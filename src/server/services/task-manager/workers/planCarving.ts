import { AutoCarver } from '../../../lib/CncAutoCarve';
import { getNaturalDepth } from '../../../lib/CncAutoCarve/modelDepth';
import logger from '../../../lib/logger';
import sendMessage from '../utils/sendMessage';

const log = logger('worker:planCarving');

/**
 * Find the bits and passes that suit a 3D model.
 */
const planCarving = async ({ modelInfo, bits, goal }) => {
    try {
        if (!modelInfo.materials.isRotate && !modelInfo.gcodeConfig.targetDepth) {
            modelInfo.gcodeConfig.targetDepth = Math.round(getNaturalDepth(modelInfo) * 100) / 100;
        }
        const plan = await new AutoCarver().plan({ modelInfo, bits, goal }, (progress: number) => {
            sendMessage({ status: 'progress', value: progress });
        });
        sendMessage({ status: 'complete', value: { ...plan, targetDepth: modelInfo.gcodeConfig.targetDepth } });
    } catch (e) {
        log.error(e);
        sendMessage({ status: 'complete', value: { error: e.message } });
    }
};

export default planCarving;
