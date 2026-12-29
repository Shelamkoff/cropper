import { calcFitScale } from './utils.js'

/**
 * Manages the DOM subtree for the crop area:
 * viewport container → image element → shape mask overlay.
 */
export class Viewport {
    /** @type {HTMLElement} */ #el
    /** @type {HTMLImageElement} */ #imgEl
    /** @type {HTMLElement | null} */ #maskEl = null
    /** @type {import('./types.d.ts').IShapeStrategy} */ #shape
    /** @type {{ width: number, height: number }} */ #size
    /** @type {{ width: number, height: number }} */ #imageNaturalSize
    /** @type {number} */ #fitScale
    /** @type {number | null} */ #renderedScale = null
    /** @type {ResizeObserver | null} */ #resizeObserver = null
    /** @type {((size: { width: number, height: number }) => void) | null} */ #onResize = null
    /** @type {boolean} */ #destroyed = false

    /**
     * @param {{
     *   image: HTMLImageElement,
     *   shape: import('./types.d.ts').IShapeStrategy,
     *   size: { width: number, height: number },
     *   ownerDocument?: Document,
     *   label?: string,
     * }} params
     */
    constructor({ image, shape, size, ownerDocument = image.ownerDocument, label }) {
        const document = ownerDocument
        this.#shape = shape
        this.#size = size
        this.#imageNaturalSize = { width: image.naturalWidth, height: image.naturalHeight }
        this.#fitScale = calcFitScale(this.#imageNaturalSize, size)

        // Viewport container
        this.#el = document.createElement('div')
        this.#el.className = 'oe-cropper-viewport'
        this.#el.style.width = size.width + 'px'
        this.#el.style.height = size.height + 'px'
        this.#el.setAttribute('tabindex', '0')
        this.#el.setAttribute('role', 'group')
        this.#el.setAttribute('aria-label', typeof label === 'string' && label.trim() ? label : 'Image crop area')

        // Preview and export share the owned image, independent of the caller's element.
        this.#imgEl = image
        this.#imgEl.className = 'oe-cropper-img'
        this.#imgEl.draggable = false
        this.#imgEl.style.transformOrigin = '0 0'
        this.#el.appendChild(this.#imgEl)

        // Shape mask
        this.#maskEl = shape.renderMask(size, document)
        this.#el.appendChild(this.#maskEl)

        // Observe resize
        this.#resizeObserver = new document.defaultView.ResizeObserver((entries) => {
            if (this.#destroyed) return
            const entry = entries[0]
            if (!entry) return
            const { width, height } = entry.contentRect
            if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return
            if (width === this.#size.width && height === this.#size.height) return
            this.#size = { width, height }
            this.#fitScale = calcFitScale(this.#imageNaturalSize, this.#size)
            this.#onResize?.(this.#size)
        })
        try {
            this.#resizeObserver.observe(this.#el)
        } catch (error) {
            // The caller still owns the shape until construction succeeds.
            this.#destroyed = true
            try { this.#resizeObserver.disconnect() } catch { /* preserve the setup failure */ }
            throw error
        }
    }

    /** The viewport DOM element. */
    get element() { return this.#el }

    /** The image element inside the viewport. */
    get imageElement() { return this.#imgEl }

    /** Current viewport size. */
    get size() { return this.#size }

    /** The natural image size. */
    get imageNaturalSize() { return this.#imageNaturalSize }

    /** Scale factor that makes the image fit entirely in the viewport. */
    get fitScale() { return this.#fitScale }

    /**
     * Set a callback for viewport resize events.
     *
     * @param {(size: { width: number, height: number }) => void} fn
     */
    set onResize(fn) { this.#onResize = fn }

    /**
     * Apply a transform state to the image element using CSS transforms.
     * Coordinates are in "fitted" space: (0,0) is the viewport origin,
     * and the image is initially positioned so it's centered and fits.
     *
     * @param {import('./TransformState.js').TransformState} state
     */
    applyTransform(state) {
        const scale = this.#fitScale * state.scale
        if (scale !== this.#renderedScale) {
            this.#imgEl.style.width = `${this.#imageNaturalSize.width * scale}px`
            this.#imgEl.style.height = `${this.#imageNaturalSize.height * scale}px`
            this.#renderedScale = scale
        }
        this.#imgEl.style.transform =
            `translate(${state.x}px, ${state.y}px) rotate(${state.rotation}deg)`
    }

    /**
     * Mount the viewport into a container element.
     *
     * @param {HTMLElement} container
     */
    mount(container) {
        if (container.ownerDocument !== this.#el.ownerDocument) {
            throw new TypeError('Viewport cannot move to another document')
        }
        container.appendChild(this.#el)
    }

    destroy() {
        if (this.#destroyed) return
        this.#destroyed = true
        const observer = this.#resizeObserver
        this.#resizeObserver = null
        this.#onResize = null
        try {
            observer?.disconnect()
        } finally {
            try { this.#shape.destroy() }
            finally { this.#el.remove() }
        }
    }
}
