// Pointer and touch coordinates include the visual CSS scale. Crop transforms
// use the layout size reported by the viewport's ResizeObserver instead.
/** @param {import('../types.d.ts').InteractionContext} ctx */
export function viewportCoordinates(ctx) {
    const element = ctx.viewportElement
    const { left, top, width, height } = element.getBoundingClientRect()
    const size = ctx.viewportSize
    const style = size && element.ownerDocument?.defaultView?.getComputedStyle?.(element)
    const px = value => Number.parseFloat(value) || 0
    // The unpadded viewport's absolute image starts inside its border, while
    // getBoundingClientRect includes that border. Convert the whole box to
    // layout pixels before taking the content-relative point.
    const unpadded = style && [style.paddingLeft, style.paddingRight, style.paddingTop, style.paddingBottom]
        .every(value => px(value) === 0)
    const borderLeft = unpadded && size.width > 0 && width > 0 ? px(style.borderLeftWidth) : 0
    const borderRight = unpadded && size.width > 0 && width > 0 ? px(style.borderRightWidth) : 0
    const borderTop = unpadded && size.height > 0 && height > 0 ? px(style.borderTopWidth) : 0
    const borderBottom = unpadded && size.height > 0 && height > 0 ? px(style.borderBottomWidth) : 0
    const scaleX = width > 0 && size?.width > 0 ? (size.width + borderLeft + borderRight) / width : 1
    const scaleY = height > 0 && size?.height > 0 ? (size.height + borderTop + borderBottom) / height : 1
    return (/** @type {{ clientX: number, clientY: number }} */ point) => ({
        x: (point.clientX - left) * scaleX - borderLeft,
        y: (point.clientY - top) * scaleY - borderTop,
    })
}
