import type { ClipRegion, OutputConfig } from './types.js'
import type { TransformState } from './TransformState.js'

export function setFillColor(ctx: CanvasRenderingContext2D, color: string): void

export class Renderer {
    render(params: {
        image: HTMLImageElement
        transform: TransformState
        clipRegion: ClipRegion
        fitScale: number
        outputConfig: OutputConfig
        ownerDocument?: Document
    }): Promise<Blob>
}
