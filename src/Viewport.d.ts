import type { IShapeStrategy, Size } from './types.js'
import type { TransformState } from './TransformState.js'

export class Viewport {
    constructor(params: {
        image: HTMLImageElement
        shape: IShapeStrategy
        size: Size
        ownerDocument?: Document
        label?: string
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
