// ── Transform ──────────────────────────────────────────────

export interface Transform {
    /** Horizontal offset in viewport pixels */
    x: number
    /** Vertical offset in viewport pixels */
    y: number
    /** Zoom factor (1 = image fits viewport) */
    scale: number
    /** Rotation in degrees */
    rotation: number
}

export interface TransformLimits {
    minScale: number
    maxScale: number
    allowRotation: boolean
}

// ── Shape ──────────────────────────────────────────────────

export type ShapeType = 'circle' | 'rectangle' | 'free'

export interface ShapeConfig {
    type: ShapeType
    /** Width / height ratio, used by 'rectangle'. Default: 1 */
    aspectRatio?: number
}

export interface ClipRegion {
    type: 'circle' | 'rect'
    /** Center X in viewport coordinates */
    cx: number
    /** Center Y in viewport coordinates */
    cy: number
    /** Half-width (for circle: radius) */
    rx: number
    /** Half-height (for circle: radius) */
    ry: number
}

export interface IShapeStrategy {
    /** Create the mask overlay element */
    renderMask(viewportSize: Size, ownerDocument?: Document): HTMLElement
    /** Get the clip region in viewport coordinates */
    getClipRegion(viewportSize: Size): ClipRegion
    /** Update mask on viewport resize */
    update(viewportSize: Size): void
    /** Clean up DOM / listeners */
    destroy(): void
}

// ── Interaction ────────────────────────────────────────────

export interface InteractionContext {
    getTransform(): Transform
    setTransform(t: Transform): void
    readonly viewportElement: HTMLElement
    /** Snapshot of the current measured viewport size. */
    readonly viewportSize: Size
    /** Snapshot of the current owned image size. */
    readonly imageSize: Size
    /** Snapshot of the configured transform limits. */
    readonly limits: TransformLimits
}

export interface IInteractionHandler {
    attach(ctx: InteractionContext): void
    detach(): void
    enabled: boolean
}

// ── Output ─────────────────────────────────────────────────

export type OutputFormat = 'image/webp' | 'image/png' | 'image/jpeg'

export interface OutputConfig {
    /** Output width in pixels. Default: 512 */
    width: number
    /** Output height in pixels. Default: same as width */
    height?: number
    /** Image format. Default: 'image/webp' */
    format?: OutputFormat
    /** Compression quality 0..1. Default: 0.85 */
    quality?: number
    /** Background fill for areas outside image. Default: '#000' */
    fillColor?: string
}

// ── Locale ─────────────────────────────────────────────────

export interface CropperLocale {
    confirm: string
    cancel: string
    title: string
    zoomIn: string
    zoomOut: string
    rotateLeft: string
    rotateRight: string
    reset: string
    /** Accessible name of the keyboard crop area. Default: 'Image crop area'. */
    viewportLabel?: string
}

// ── Options ────────────────────────────────────────────────

export interface Size {
    width: number
    height: number
}

export type CropperSource = File | Blob | string | HTMLImageElement

export interface CropperOptions {
    /** Image source */
    source: CropperSource
    /** DOM realm for the instance; inferred from container or image when omitted. */
    ownerDocument?: Document
    /** Container element to mount the cropper into */
    container?: HTMLElement
    /** Crop shape config. Default: { type: 'circle' } */
    shape?: ShapeConfig
    /** Output config. Default: { width: 512 } */
    output?: Partial<OutputConfig>
    /** Transform limits. */
    limits?: Partial<TransformLimits>
    /** Initial transform override */
    initialTransform?: Partial<Transform>
    /** Viewport size in px or { width, height }. Default: 360 */
    viewportSize?: number | Size
    /** Enabled built-in interactions. Default: ['drag', 'wheel', 'pinch', 'keyboard'] */
    interactions?: Array<'drag' | 'wheel' | 'pinch' | 'keyboard'>
    /** Custom shape strategy (overrides `shape`). Open/Closed principle. */
    shapeStrategy?: IShapeStrategy
    /** Additional custom interaction handlers. */
    customInteractions?: IInteractionHandler[]
    /** Theme. Default: 'dark' */
    theme?: 'light' | 'dark'
    /** i18n overrides */
    locale?: Partial<CropperLocale>
}

export type CropperDialogOptions = Omit<CropperOptions, 'source' | 'container'> & {
    /** Show the owned dialog toolbar. Default: true */
    toolbar?: boolean
    confirmText?: string
    cancelText?: string
    title?: string
    /** Owner cancellation. Aborting resolves the dialog result with null. */
    signal?: AbortSignal
}

export type CropperDialogState = 'idle' | 'open' | 'closed' | 'destroyed'

// ── Events ─────────────────────────────────────────────────

export type CropperEventMap = {
    ready: [payload: { imageSize: Size }]
    change: [payload: { transform: Transform }]
    crop: [payload: { blob: Blob; transform: Transform }]
    error: [payload: { error: Error }]
    destroy: []
}
