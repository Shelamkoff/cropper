import type {
    CropperOptions,
    CropperEventMap,
    Transform,
} from './types.js'

export class Cropper {
    constructor(options: CropperOptions)

    /** The viewport DOM element (available after 'ready' event). */
    readonly element: HTMLElement | null

    /** Whether the cropper is initialized and ready. */
    readonly ready: boolean

    // Events
    on<E extends keyof CropperEventMap>(
        event: E,
        handler: (this: undefined, ...args: CropperEventMap[E]) => void,
    ): () => void

    off<E extends keyof CropperEventMap>(
        event: E,
        handler: (...args: CropperEventMap[E]) => void,
    ): void

    once<E extends keyof CropperEventMap>(
        event: E,
        handler: (this: undefined, ...args: CropperEventMap[E]) => void,
    ): () => void

    // Transform
    getTransform(): Transform
    /** Throws before initial image geometry is calculated; use initialTransform or wait for ready. */
    setTransform(partial: Partial<Transform>): void
    reset(): void

    // Crop
    crop(): Promise<Blob>

    // DOM
    mount(container: HTMLElement): void

    // Lifecycle
    destroy(): void
}
