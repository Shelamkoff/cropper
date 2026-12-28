// Pointer and touch coordinates include the visual CSS scale. Crop transforms
// use the layout size reported by the viewport's ResizeObserver instead.
/** @param {import('../types.d.ts').InteractionContext} ctx */
export function viewportCoordinates(ctx) {
    const { left, top, width, height } = ctx.viewportElement.getBoundingClientRect()
    const size = ctx.viewportSize
    const scaleX = width > 0 && size?.width > 0 ? size.width / width : 1
    const scaleY = height > 0 && size?.height > 0 ? size.height / height : 1
    return (/** @type {{ clientX: number, clientY: number }} */ point) => ({
        x: (point.clientX - left) * scaleX,
        y: (point.clientY - top) * scaleY,
    })
}
