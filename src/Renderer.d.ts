import type { ClipRegion, OutputConfig } from './types.d.ts'
import type { TransformState } from './TransformState.d.ts'

export class Renderer {
    render(params: {
        image: HTMLImageElement
        transform: TransformState
        clipRegion: ClipRegion
        fitScale: number
        outputConfig: OutputConfig
    }): Promise<Blob>
}
