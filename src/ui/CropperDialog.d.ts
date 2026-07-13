import type {
    CropperDialogState,
    CropperDialogOptions,
    CropperSource,
} from '../types.js'

/** Owned modal UI session for Cropper. */
export class CropperDialog {
    constructor(source: CropperSource, opts?: CropperDialogOptions)

    /** Resolves exactly once; cancellation and destruction resolve with null. */
    readonly result: Promise<Blob | null>
    /** Detached or mounted overlay element. */
    readonly element: HTMLElement
    /** Current lifecycle state. */
    readonly state: CropperDialogState

    open(container?: HTMLElement): this
    cancel(): void
    destroy(): void
}
