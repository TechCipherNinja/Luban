/**
 * Bit shapes.
 *
 * A bit is described by how high its cutting surface is above the tip at a given distance from
 * the axis: 0 under a flat bit, a sphere for a ball bit, a cone for a V-bit. Beyond the cutting
 * length the (possibly wider) shank counts as part of the bit, so it can't be driven into a wall.
 */
const V_BIT_TIP_DIAMETER = 0.2;

export const DEFAULT_CUTTING_LENGTH = 12;

export const createTool = ({ type, diameter, angle, shaftDiameter, cuttingLength = DEFAULT_CUTTING_LENGTH }, margin = 0) => {
    const shaftRadius = Math.max(shaftDiameter || diameter, diameter) / 2;

    let radius = diameter / 2;
    let height;
    if (type === 'vbit') {
        // Snapmaker's V-bit profiles give either the tip or the shank as the diameter
        const tip = Math.min(diameter, V_BIT_TIP_DIAMETER) / 2;
        const slope = 1 / Math.tan((angle / 2) * Math.PI / 180);
        radius = shaftRadius;
        height = (d) => (d <= tip ? 0 : (d - tip) * slope);
    } else if (type === 'ball') {
        height = (d) => radius - Math.sqrt(Math.max(0, radius * radius - d * d));
    } else {
        height = () => 0;
    }

    return {
        type,
        diameter: type === 'vbit' ? V_BIT_TIP_DIAMETER : diameter,
        // radius of everything that could touch the work
        reach: Math.max(radius, shaftRadius) + margin,
        cutRadius: radius,
        // margin widens the bit, which keeps it that far away from walls
        height: (d) => {
            const inner = Math.max(0, d - margin);
            if (inner <= radius + 1e-9) {
                return Math.min(height(inner), type === 'vbit' ? Infinity : cuttingLength);
            }
            return inner <= shaftRadius + 1e-9 ? cuttingLength : Infinity;
        }
    };
};

/** How much wider a bit is taken to be, so that rounding to the grid never cuts into the model */
export const getMargin = (step) => Math.min(step * 0.75, 0.12);
