import { EventBus } from '@shelamkoff/event-bus'
import { readOptions, readTransform } from './options.js'
import { TransformState } from './TransformState.js'
import { Viewport } from './Viewport.js'
import { Renderer, setFillColor } from './Renderer.js'
import { CircleShape } from './shapes/CircleShape.js'
import { RectangleShape } from './shapes/RectangleShape.js'
import { FreeShape } from './shapes/FreeShape.js'
import { DragHandler } from './interactions/DragHandler.js'
import { WheelZoomHandler } from './interactions/WheelZoomHandler.js'
import { PinchZoomHandler } from './interactions/PinchZoomHandler.js'
import { KeyboardHandler } from './interactions/KeyboardHandler.js'
import { loadImage, calcFitScale, remapTransformForViewportResize, isBlob, isImageElement, isHTMLElement, resolveOwnerDocument } from './utils.js'

/** @type {import('./types.d.ts').TransformLimits} */
const DEFAULT_LIMITS = { minScale: 0.2, maxScale: 10, allowRotation: false }

/** @type {import('./types.d.ts').OutputConfig} */
const DEFAULT_OUTPUT = { width: 512, format: 'image/webp', quality: 0.85, fillColor: '#000' }

const DEFAULT_INTERACTIONS = /** @type {const} */ (['drag', 'wheel', 'pinch', 'keyboard'])
const SUPPORTED_INTERACTIONS = new Set(DEFAULT_INTERACTIONS)
const SUPPORTED_OUTPUT_FORMATS = new Set(['image/webp', 'image/png', 'image/jpeg'])

const isConfigObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * @param {string} message
 * @param {unknown} error
 */
function reportCleanupError(message, error) {
    try {
        console.error(message, error)
    } catch {
        // A host logger must not interrupt cleanup.
    }
}

/** @type {(cropper: Cropper) => { x: number, y: number }} */
let viewportCenter

// Internal dialog helper, not a package export. Use the same measured
// crop coordinates as the keyboard, mask and renderer without a layout read.
export function getViewportCenter(cropper) {
    return viewportCenter(cropper)
}

/**
 * Cropper facade — the main public class.
 * Orchestrates Viewport, Shape, Interactions, Renderer, and EventBus.
 */
export class Cropper {
    static {
        viewportCenter = cropper => ({
            x: cropper.#viewportSize.width / 2,
            y: cropper.#viewportSize.height / 2,
        })
    }

    /** @type {EventBus<import('./types.d.ts').CropperEventMap>} */ #events
    /** @type {Viewport | null} */ #viewport = null
    /** @type {TransformState} */ #state
    /** @type {TransformState} */ #initialState
    /** @type {import('./types.d.ts').IShapeStrategy | null} */ #shape
    /** @type {import('./types.d.ts').IInteractionHandler[]} */ #handlers = []
    /** @type {Renderer} */ #renderer
    /** @type {HTMLImageElement | null} */ #image = null
    /** @type {import('./types.d.ts').CropperOptions} */ #options
    /** @type {import('./types.d.ts').TransformLimits} */ #limits
    /** @type {import('./types.d.ts').OutputConfig} */ #outputConfig
    /** @type {{ width: number, height: number }} */ #viewportSize
    /** @type {(() => void) | null} */ #imageCleanup = null
    /** @type {HTMLElement | null} */ #mountContainer = null
    /** @type {AbortController} */ #loadController
    /** @type {Document | null} */ #ownerDocument
    /** @type {boolean} */ #destroyed = false
    /** @type {boolean} */ #ready = false
    /** @type {boolean} */ #fitted = false

    /**
     * @param {import('./types.d.ts').CropperOptions} options
     */
    constructor(options) {
        if (!isConfigObject(options)) throw new TypeError('Cropper options must be an object')
        options = readOptions(options, ['source', 'container'])
        const validSource = (typeof options.source === 'string' && options.source.trim() !== '')
            || isBlob(options.source)
            || isImageElement(options.source)
        if (!validSource) throw new TypeError('Cropper requires a valid image source')
        this.#ownerDocument = resolveOwnerDocument(options.ownerDocument, options.container, options.source)
        this.#loadController = new this.#ownerDocument.defaultView.AbortController()
        if (options.interactions !== undefined && !Array.isArray(options.interactions)) {
            throw new TypeError('Cropper interactions must be an array')
        }
        if (options.customInteractions !== undefined && !Array.isArray(options.customInteractions)) {
            throw new TypeError('Cropper customInteractions must be an array')
        }
        for (const name of options.interactions ?? []) {
            if (!SUPPORTED_INTERACTIONS.has(name)) {
                throw new TypeError(`Unsupported interaction: ${String(name)}`)
            }
        }
        for (const handler of options.customInteractions ?? []) {
            if (!handler || typeof handler.attach !== 'function' || typeof handler.detach !== 'function') {
                throw new TypeError('Cropper custom interactions must implement attach() and detach()')
            }
        }
        for (const key of ['shape', 'output', 'limits', 'initialTransform', 'locale']) {
            if (options[key] !== undefined && !isConfigObject(options[key])) {
                throw new TypeError(`Cropper ${key} must be an object`)
            }
        }
        if (options.theme !== undefined && options.theme !== 'light' && options.theme !== 'dark') {
            throw new TypeError('Cropper theme must be "light" or "dark"')
        }
        if (options.shapeStrategy !== undefined && (!options.shapeStrategy
            || ['renderMask', 'getClipRegion', 'update', 'destroy']
                .some(method => typeof options.shapeStrategy[method] !== 'function'))) {
            throw new TypeError('Cropper shapeStrategy does not implement IShapeStrategy')
        }
        this.#options = {
            ...options,
            interactions: options.interactions ? [...options.interactions] : undefined,
            customInteractions: options.customInteractions ? [...options.customInteractions] : undefined,
        }
        this.#mountContainer = this.#options.container ?? null
        this.#events = new EventBus()
        this.#renderer = new Renderer()
        this.#state = new TransformState()
        this.#initialState = this.#state

        // Resolve viewport size
        const vs = this.#options.viewportSize ?? 360
        this.#viewportSize = typeof vs === 'number' ? { width: vs, height: vs } : vs
        if (!Number.isFinite(this.#viewportSize.width) || !Number.isFinite(this.#viewportSize.height)
            || this.#viewportSize.width <= 0 || this.#viewportSize.height <= 0) {
            throw new RangeError('viewportSize width and height must be positive finite numbers')
        }

        // Resolve limits
        this.#limits = { ...DEFAULT_LIMITS, ...this.#options.limits }
        if (!Number.isFinite(this.#limits.minScale) || !Number.isFinite(this.#limits.maxScale)
            || this.#limits.minScale <= 0 || this.#limits.maxScale < this.#limits.minScale) {
            throw new RangeError('limits must satisfy 0 < minScale <= maxScale')
        }
        if (typeof this.#limits.allowRotation !== 'boolean') {
            throw new TypeError('limits.allowRotation must be a boolean')
        }

        // Resolve output
        this.#outputConfig = { ...DEFAULT_OUTPUT, ...this.#options.output }
        const outputHeight = this.#outputConfig.height ?? this.#outputConfig.width
        if (!Number.isFinite(this.#outputConfig.width) || !Number.isFinite(outputHeight)
            || !Number.isInteger(this.#outputConfig.width) || !Number.isInteger(outputHeight)
            || this.#outputConfig.width <= 0 || outputHeight <= 0) {
            throw new RangeError('output width and height must be positive integers')
        }
        if (!SUPPORTED_OUTPUT_FORMATS.has(this.#outputConfig.format ?? 'image/webp')) {
            throw new TypeError('output format must be image/webp, image/png, or image/jpeg')
        }
        if (this.#outputConfig.quality !== undefined
            && (!Number.isFinite(this.#outputConfig.quality)
                || this.#outputConfig.quality < 0 || this.#outputConfig.quality > 1)) {
            throw new RangeError('output quality must be between 0 and 1')
        }
        if (typeof this.#outputConfig.fillColor !== 'string' || this.#outputConfig.fillColor.trim() === '') {
            throw new TypeError('output fillColor must be a non-empty string')
        }
        if (this.#outputConfig.fillColor !== DEFAULT_OUTPUT.fillColor) {
            const probe = this.#ownerDocument.createElement('canvas').getContext('2d')
            if (!probe) throw new Error('Canvas 2D context not available')
            setFillColor(probe, this.#outputConfig.fillColor)
        }

        // Resolve shape strategy
        this.#shape = this.#createShape()

        // Start async init
        this.#init()
    }

    async #init() {
        try {
            const { image, cleanup } = await loadImage(this.#options.source, this.#loadController.signal, this.#ownerDocument)
            if (this.#destroyed) { cleanup(); return }

            this.#image = image
            this.#imageCleanup = cleanup

            // Calculate initial transform: image centered and fitted
            const fitScale = calcFitScale(
                { width: image.naturalWidth, height: image.naturalHeight },
                this.#viewportSize,
            )
            const baseW = image.naturalWidth * fitScale
            const baseH = image.naturalHeight * fitScale
            const initX = (this.#viewportSize.width - baseW) / 2
            const initY = (this.#viewportSize.height - baseH) / 2

            this.#initialState = TransformState.from({
                x: initX,
                y: initY,
                scale: 1,
                rotation: 0,
                ...this.#options.initialTransform,
            }).clamp(this.#limits)
            this.#state = this.#initialState
            this.#fitted = true

            // Transfer shape ownership to the viewport after its custom mask
            // has finished installing. A callback can destroy us during setup.
            const shape = this.#shape
            this.#shape = null
            let viewport
            try {
                viewport = new Viewport({
                    image, shape, size: this.#viewportSize, ownerDocument: this.#ownerDocument,
                    label: this.#options.locale?.viewportLabel,
                })
            } catch (error) {
                try { shape.destroy() } catch { /* preserve the initialization error */ }
                throw error
            }
            if (this.#destroyed) {
                try { viewport.destroy() } catch (error) {
                    console.error('Cropper: viewport failed to destroy', error)
                }
                return
            }
            this.#shape = shape
            this.#viewport = viewport
            viewport.applyTransform(this.#state)

            // Do not block native touch scrolling when no enabled crop
            // interaction owns touch gestures. Custom handlers retain the
            // existing gesture surface because their input policy is unknown.
            const interactions = this.#options.interactions ?? DEFAULT_INTERACTIONS
            if (!interactions.includes('drag') && !interactions.includes('pinch')
                && !this.#options.customInteractions?.length) {
                viewport.element.classList.add('oe-cropper-viewport--native-touch')
            }

            // Apply theme class
            if (this.#options.theme === 'light') {
                viewport.element.classList.add('oe-theme-light')
            }

            // Handle viewport resize
            viewport.onResize = (size) => {
                const previousSize = this.#viewportSize
                const imageSize = { width: image.naturalWidth, height: image.naturalHeight }
                const previousFit = calcFitScale(imageSize, previousSize)
                const nextFit = calcFitScale(imageSize, size)
                const ratio = nextFit / previousFit

                const previous = this.#state
                const next = this.#remapForResize(previous, previousSize, size, ratio)
                this.#state = next
                this.#initialState = this.#remapForResize(this.#initialState, previousSize, size, ratio)
                this.#viewportSize = size
                this.#viewport?.applyTransform(this.#state)
                try {
                    this.#shape?.update(size)
                } catch (error) {
                    this.#events.emit('error', {
                        error: error instanceof Error ? error : new Error(String(error)),
                    })
                }
                // A custom shape or error listener can replace the transform or destroy the cropper.
                if (!this.#destroyed && this.#state === next && !next.equals(previous)) {
                    this.#events.emit('change', { transform: next.toPlain() })
                }
            }

            // Mount after installing the resize handler: the connected viewport
            // may reconcile its initial content box synchronously.
            if (this.#mountContainer) {
                viewport.mount(this.#mountContainer)
                if (this.#destroyed) return
            }

            // Create and attach interaction handlers
            this.#attachInteractions(viewport.element)
            if (this.#destroyed) return

            // Runtime configuration is fully materialized at this point. Avoid
            // retaining the original source and custom option objects forever
            // when a long-lived consumer keeps the Cropper instance.
            this.#options = { source: '' }

            this.#ready = true
            this.#events.emit('ready', {
                imageSize: { width: image.naturalWidth, height: image.naturalHeight },
            })
        } catch (err) {
            if (this.#destroyed) return
            // Retire each attachment before invoking extension cleanup. A detach()
            // can synchronously destroy the owner and drain the remaining handlers.
            while (this.#handlers.length) {
                const handler = this.#handlers.pop()
                try { handler.detach() } catch { /* initialization already failed */ }
            }
            if (this.#destroyed) return
            try {
                if (this.#viewport) this.#viewport.destroy()
                else this.#shape?.destroy()
            } catch { /* initialization already failed */ }
            this.#viewport = null
            this.#shape = null
            try { this.#imageCleanup?.() } catch { /* initialization already failed */ }
            this.#imageCleanup = null
            this.#image = null
            this.#fitted = false
            this.#mountContainer = null
            this.#options = { source: '' }
            this.#events.emit('error', {
                error: err instanceof Error ? err : new Error(String(err)),
            })
        }
    }

    /** @param {HTMLElement} viewportElement */
    #attachInteractions(viewportElement) {
        const enabled = new Set(this.#options.interactions ?? DEFAULT_INTERACTIONS)

        /** @type {Record<string, () => import('./types.d.ts').IInteractionHandler>} */
        const factories = {
            drag: () => new DragHandler(),
            wheel: () => new WheelZoomHandler(),
            pinch: () => new PinchZoomHandler(),
            keyboard: () => new KeyboardHandler(),
        }

        const handlers = [
            ...Array.from(enabled, name => factories[name]()),
            ...(this.#options.customInteractions ?? []),
        ]
        for (const handler of handlers) {
            let attached = false
            try {
                handler.attach(this.#createInteractionContext(viewportElement))
                if (this.#destroyed) return
                this.#handlers.push(handler)
                attached = true
            } finally {
                // Attach can allocate resources before throwing or call destroy()
                // and then continue running. Clean up after it returns in either case.
                if (!attached) {
                    try { handler.detach() } catch (error) {
                        reportCleanupError('Cropper: interaction failed to detach', error)
                    }
                }
            }
        }
    }

    /**
     * @param {HTMLElement} viewportElement
     * @returns {import('./types.d.ts').InteractionContext}
     */
    #createInteractionContext(viewportElement) {
        const cropper = this
        return {
            getTransform: () => cropper.#state.toPlain(),
            setTransform: (t) => cropper.setTransform(t),
            get viewportElement() { return viewportElement },
            get viewportSize() { return { ...cropper.#viewportSize } },
            get imageSize() {
                return cropper.#image
                    ? { width: cropper.#image.naturalWidth, height: cropper.#image.naturalHeight }
                    : { width: 0, height: 0 }
            },
            get limits() { return { ...cropper.#limits } },
        }
    }

    /**
     * @returns {import('./types.d.ts').IShapeStrategy}
     */
    #createShape() {
        if (this.#options.shapeStrategy) return this.#options.shapeStrategy

        const config = this.#options.shape ?? { type: 'circle' }
        switch (config.type) {
            case 'circle': return new CircleShape()
            case 'rectangle': return new RectangleShape(config.aspectRatio)
            case 'free': return new FreeShape()
            default: throw new TypeError(`Unsupported crop shape: ${String(config.type)}`)
        }
    }

    /**
     * Preserve the image point under the viewport centre when responsive layout
     * changes the fitted coordinate system.
     *
     * @param {TransformState} state
     * @param {{ width: number, height: number }} previousSize
     * @param {{ width: number, height: number }} nextSize
     * @param {number} fitRatio
     * @returns {TransformState}
     */
    #remapForResize(state, previousSize, nextSize, fitRatio) {
        return TransformState.from(remapTransformForViewportResize(
            state.toPlain(), previousSize, nextSize, fitRatio,
        )).clamp(this.#limits)
    }

    // ── Public API: Events ─────────────────────────────────

    /**
     * @template {keyof import('./types.d.ts').CropperEventMap} E
     * @param {E} event
     * @param {(this: undefined, ...args: import('./types.d.ts').CropperEventMap[E]) => void} handler
     * @returns {() => void}
     */
    on(event, handler) {
        this.#assertAlive()
        return this.#events.on(event, handler)
    }

    /**
     * @template {keyof import('./types.d.ts').CropperEventMap} E
     * @param {E} event
     * @param {(...args: import('./types.d.ts').CropperEventMap[E]) => void} handler
     */
    off(event, handler) { this.#events.off(event, handler) }

    /**
     * @template {keyof import('./types.d.ts').CropperEventMap} E
     * @param {E} event
     * @param {(this: undefined, ...args: import('./types.d.ts').CropperEventMap[E]) => void} handler
     * @returns {() => void}
     */
    once(event, handler) {
        this.#assertAlive()
        return this.#events.once(event, handler)
    }

    // ── Public API: Transform ──────────────────────────────

    /**
     * Get the current transform as a plain object.
     *
     * @returns {import('./types.d.ts').Transform}
     */
    getTransform() { return this.#state.toPlain() }

    /**
     * Update the transform (partial or full).
     *
     * @param {Partial<import('./types.d.ts').Transform>} partial
     */
    setTransform(partial) {
        this.#assertFitted()
        // Structural getters may synchronously edit or destroy the cropper.
        // Merge the snapshot into the state that is current after those reads.
        const patch = readTransform(partial)
        this.#assertFitted()
        const prev = this.#state
        const next = TransformState.from({ ...prev.toPlain(), ...patch }).clamp(this.#limits)
        if (next.equals(prev)) return

        this.#state = next
        this.#viewport?.applyTransform(next)
        this.#events.emit('change', { transform: next.toPlain() })
    }

    /** Reset to the initial fit transform. */
    reset() {
        this.#assertAlive()
        if (this.#state.equals(this.#initialState)) return
        this.#assertFitted()
        this.#state = this.#initialState
        this.#viewport?.applyTransform(this.#state)
        this.#events.emit('change', { transform: this.#state.toPlain() })
    }

    // ── Public API: Crop ───────────────────────────────────

    /**
     * Produce the cropped image blob.
     *
     * @returns {Promise<Blob>}
     */
    async crop() {
        this.#assertAlive()
        if (!this.#ready || !this.#image) throw new Error('Image not loaded')

        if (!this.#shape) throw new Error('Cropper is destroyed')
        const transform = this.#state
        const image = this.#image
        const viewportSize = this.#viewportSize
        let blob
        try {
            // The custom clip callback can synchronously mount or resize the
            // cropper. Keep its input size, fitted scale and transform from
            // the same invocation, without rolling back the newer preview.
            const fitScale = this.#viewport?.fitScale ?? calcFitScale(
                { width: image.naturalWidth, height: image.naturalHeight },
                viewportSize,
            )
            const clipRegion = this.#shape.getClipRegion(viewportSize)
            this.#assertAlive()

            blob = await this.#renderer.render({
                image,
                transform,
                clipRegion,
                fitScale,
                outputConfig: this.#outputConfig,
                ownerDocument: this.#ownerDocument,
            })
        } catch (cause) {
            const error = cause instanceof Error ? cause : new Error(String(cause))
            if (!this.#destroyed) this.#events.emit('error', { error })
            throw error
        }

        this.#events.emit('crop', { blob, transform: transform.toPlain() })
        return blob
    }

    // ── Public API: DOM ────────────────────────────────────

    /** The viewport DOM element (available after 'ready' event). */
    get element() { return this.#viewport?.element ?? null }

    /** Whether the cropper is initialized and ready. */
    get ready() { return this.#ready }

    /**
     * Mount the viewport into a container.
     *
     * @param {HTMLElement} container
     */
    mount(container) {
        this.#assertAlive()
        if (!isHTMLElement(container) || container.ownerDocument !== this.#ownerDocument) {
            throw new TypeError('container must be an HTMLElement in ownerDocument')
        }
        this.#mountContainer = container
        this.#viewport?.mount(container)
    }

    #assertAlive() {
        if (this.#destroyed) throw new Error('Cropper is destroyed')
    }

    #assertFitted() {
        this.#assertAlive()
        // Public edits cannot be committed against the provisional pre-image
        // transform. A custom mask/interaction may still edit once the fitted
        // state exists, even before the ready event.
        if (!this.#fitted) throw new Error('Image geometry not initialized')
    }

    // ── Public API: Lifecycle ──────────────────────────────

    destroy() {
        if (this.#destroyed) return
        this.#destroyed = true

        this.#loadController.abort()
        this.#ready = false

        for (let i = this.#handlers.length - 1; i >= 0; i--) {
            try {
                this.#handlers[i].detach()
            } catch (error) {
                reportCleanupError('Cropper: interaction failed to detach', error)
            }
        }
        this.#handlers = []

        if (this.#viewport) {
            try { this.#viewport.destroy() } catch (error) {
                reportCleanupError('Cropper: viewport failed to destroy', error)
            }
            this.#viewport = null
        } else {
            try { this.#shape?.destroy() } catch (error) {
                reportCleanupError('Cropper: shape failed to destroy', error)
            }
        }
        this.#shape = null

        try { this.#imageCleanup?.() } catch (error) {
            reportCleanupError('Cropper: image cleanup failed', error)
        }
        this.#imageCleanup = null
        this.#image = null
        this.#mountContainer = null
        this.#options = { source: '' }

        this.#ownerDocument = null
        this.#events.emit('destroy')
        this.#events.clear()
    }
}
