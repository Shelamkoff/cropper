import type { IShapeStrategy, ClipRegion, Size } from '../types.d.ts'

export class CircleShape implements IShapeStrategy {
    renderMask(viewportSize: Size): HTMLElement
    getClipRegion(viewportSize: Size): ClipRegion
    update(viewportSize: Size): void
    destroy(): void
}
