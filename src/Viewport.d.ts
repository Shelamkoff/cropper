import type { IShapeStrategy, Size } from './types.d.ts'
import type { TransformState } from './TransformState.d.ts'

export class Viewport {
    constructor(params: {
        image: HTMLImageElement
        shape: IShapeStrategy
        size: Size
    })

    readonly element: HTMLElement
    readonly imageElement: HTMLImageElement
    readonly size: Size
    readonly imageNaturalSize: Size
    readonly fitScale: number

    onResize: ((size: Size) => void) | null

    applyTransform(state: TransformState): void
    mount(container: HTMLElement): void
    destroy(): void
}
