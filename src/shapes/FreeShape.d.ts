import type { IShapeStrategy, ClipRegion, Size } from '../types.js'

export class FreeShape implements IShapeStrategy {
    renderMask(viewportSize: Size, ownerDocument?: Document): HTMLElement
    getClipRegion(viewportSize: Size): ClipRegion
    update(viewportSize: Size): void
    destroy(): void
}
