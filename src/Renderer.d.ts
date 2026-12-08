import type { ClipRegion, OutputConfig } from './types.js'
import type { TransformState } from './TransformState.js'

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
