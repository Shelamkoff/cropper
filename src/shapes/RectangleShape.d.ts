import type { IShapeStrategy, ClipRegion, Size } from '../types.js'

export class RectangleShape implements IShapeStrategy {
    constructor(aspectRatio?: number)
    renderMask(viewportSize: Size, ownerDocument?: Document): HTMLElement
    getClipRegion(viewportSize: Size): ClipRegion
    update(viewportSize: Size): void
    destroy(): void
}
