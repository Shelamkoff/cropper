import type { IShapeStrategy, ClipRegion, Size } from '../types.d.ts'

export class RectangleShape implements IShapeStrategy {
    constructor(aspectRatio?: number)
    renderMask(viewportSize: Size): HTMLElement
    getClipRegion(viewportSize: Size): ClipRegion
    update(viewportSize: Size): void
    destroy(): void
}
