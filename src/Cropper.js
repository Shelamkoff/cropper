import { EventBus } from '../../event-bus/index.js'
import { TransformState } from './TransformState.js'
import { Viewport } from './Viewport.js'
import { Renderer } from './Renderer.js'
import { CircleShape } from './shapes/CircleShape.js'
import { RectangleShape } from './shapes/RectangleShape.js'
import { FreeShape } from './shapes/FreeShape.js'
import { DragHandler } from './interactions/DragHandler.js'
import { WheelZoomHandler } from './interactions/WheelZoomHandler.js'
import { PinchZoomHandler } from './interactions/PinchZoomHandler.js'
import { KeyboardHandler } from './interactions/KeyboardHandler.js'
import { loadImage, calcFitScale } from './utils.js'

/** @type {import('./types.d.ts').TransformLimits} */
const DEFAULT_LIMITS = { minScale: 0.2, maxScale: 10, allowRotation: false }

/** @type {import('./types.d.ts').OutputConfig} */
const DEFAULT_OUTPUT = { width: 512, format: 'image/webp', quality: 0.85, fillColor: '#000' }

const DEFAULT_INTERACTIONS = /** @type {const} */ (['drag', 'wheel', 'pinch', 'keyboard'])

/**
 * Cropper facade — the main public class.
 * Orchestrates Viewport, Shape, Interactions, Renderer, and EventBus.
 */
export class Cropper {
    /** @type {EventBus<import('./types.d.ts').CropperEventMap>} */ #events
    /** @type {Viewport | null} */ #viewport = null
    /** @type {TransformState} */ #state
    /** @type {TransformState} */ #initialState
    /** @type {import('./types.d.ts').IShapeStrategy} */ #shape
    /** @type {import('./types.d.ts').IInteractionHandler[]} */ #handlers = []
    /** @type {Renderer} */ #renderer
    /** @type {HTMLImageElement | null} */ #image = null
    /** @type {import('./types.d.ts').CropperOptions} */ #options
    /** @type {import('./types.d.ts').TransformLimits} */ #limits
    /** @type {import('./types.d.ts').OutputConfig} */ #outputConfig
    /** @type {{ width: number, height: number }} */ #viewportSize
    /** @type {(() => void) | null} */ #imageCleanup = null
    /** @type {boolean} */ #destroyed = false
    /** @type {boolean} */ #ready = false

    /**
     * @param {import('./types.d.ts').CropperOptions} options
     */
    constructor(options) {
        this.#options = options
        this.#events = new EventBus()
        this.#renderer = new Renderer()
        this.#state = new TransformState()
        this.#initialState = this.#state

        // Resolve viewport size
        const vs = options.viewportSize ?? 360
        this.#viewportSize = typeof vs === 'number' ? { width: vs, height: vs } : vs

        // Resolve limits
        this.#limits = { ...DEFAULT_LIMITS, ...options.limits }

        // Resolve output
        this.#outputConfig = { ...DEFAULT_OUTPUT, ...options.output }

        // Resolve shape strategy
        this.#shape = this.#createShape()

        // Start async init
        this.#init()
    }

    async #init() {
        try {
            const { image, cleanup } = await loadImage(this.#options.source)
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
            })
            this.#state = this.#initialState

            // Create viewport
            this.#viewport = new Viewport({
                image,
                shape: this.#shape,
                size: this.#viewportSize,
            })
            this.#viewport.applyTransform(this.#state)

            // Apply theme class
            if (this.#options.theme === 'light') {
                this.#viewport.element.classList.add('oe-theme-light')
            }

            // Mount if container provided
            if (this.#options.container) {
                this.#viewport.mount(this.#options.container)
            }

            // Handle viewport resize
            this.#viewport.onResize = (size) => {
                this.#viewportSize = size
                this.#shape.update(size)
            }

            // Create and attach interaction handlers
            this.#attachInteractions()

            this.#ready = true
            this.#events.emit('ready', {
                imageSize: { width: image.naturalWidth, height: image.naturalHeight },
            })
        } catch (err) {
            this.#events.emit('error', {
                error: err instanceof Error ? err : new Error(String(err)),
            })
        }
    }

    #attachInteractions() {
        const enabled = this.#options.interactions ?? [...DEFAULT_INTERACTIONS]

        /** @type {Record<string, () => import('./types.d.ts').IInteractionHandler>} */
        const factories = {
            drag: () => new DragHandler(),
            wheel: () => new WheelZoomHandler(),
            pinch: () => new PinchZoomHandler(),
            keyboard: () => new KeyboardHandler(),
        }

        for (const name of enabled) {
            const factory = factories[name]
            if (factory) {
                const handler = factory()
                handler.attach(this.#createInteractionContext())
                this.#handlers.push(handler)
            }
        }

        // Custom handlers
        if (this.#options.customInteractions) {
            for (const handler of this.#options.customInteractions) {
                handler.attach(this.#createInteractionContext())
                this.#handlers.push(handler)
            }
        }
    }

    /**
     * @returns {import('./types.d.ts').InteractionContext}
     */
    #createInteractionContext() {
        const cropper = this
        return {
            getTransform: () => cropper.#state.toPlain(),
            setTransform: (t) => cropper.setTransform(t),
            get viewportElement() { return cropper.#viewport?.element ?? document.createElement('div') },
            get viewportSize() { return cropper.#viewportSize },
            get imageSize() {
                return cropper.#image
                    ? { width: cropper.#image.naturalWidth, height: cropper.#image.naturalHeight }
                    : { width: 0, height: 0 }
            },
            get limits() { return cropper.#limits },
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
            default: return new CircleShape()
        }
    }

    // ── Public API: Events ─────────────────────────────────

    /**
     * @template {keyof import('./types.d.ts').CropperEventMap} E
     * @param {E} event
     * @param {(...args: import('./types.d.ts').CropperEventMap[E]) => void} handler
     * @returns {() => void}
     */
    on(event, handler) { return this.#events.on(event, handler) }

    /**
     * @template {keyof import('./types.d.ts').CropperEventMap} E
     * @param {E} event
     * @param {(...args: import('./types.d.ts').CropperEventMap[E]) => void} handler
     */
    off(event, handler) { this.#events.off(event, handler) }

    /**
     * @template {keyof import('./types.d.ts').CropperEventMap} E
     * @param {E} event
     * @param {(...args: import('./types.d.ts').CropperEventMap[E]) => void} handler
     * @returns {() => void}
     */
    once(event, handler) { return this.#events.once(event, handler) }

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
        const prev = this.#state
        const next = TransformState.from({ ...prev.toPlain(), ...partial }).clamp(this.#limits)
        if (next.equals(prev)) return

        this.#state = next
        this.#viewport?.applyTransform(next)
        this.#events.emit('change', { transform: next.toPlain() })
    }

    /** Reset to the initial fit transform. */
    reset() {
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
        if (!this.#image) throw new Error('Image not loaded')

        const clipRegion = this.#shape.getClipRegion(this.#viewportSize)
        const fitScale = this.#viewport?.fitScale ?? calcFitScale(
            { width: this.#image.naturalWidth, height: this.#image.naturalHeight },
            this.#viewportSize,
        )

        const blob = await this.#renderer.render({
            image: this.#image,
            transform: this.#state,
            clipRegion,
            fitScale,
            outputConfig: this.#outputConfig,
        })

        this.#events.emit('crop', { blob, transform: this.#state.toPlain() })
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
        this.#viewport?.mount(container)
    }

    // ── Public API: Lifecycle ──────────────────────────────

    destroy() {
        if (this.#destroyed) return
        this.#destroyed = true

        for (const handler of this.#handlers) handler.detach()
        this.#handlers = []

        this.#viewport?.destroy()
        this.#viewport = null

        this.#imageCleanup?.()
        this.#imageCleanup = null
        this.#image = null

        this.#events.emit('destroy')
        this.#events.clear()
    }
}
