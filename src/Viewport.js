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
            this.#applySize(width, height)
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

    /** @param {number} width @param {number} height */
    #applySize(width, height) {
        if (this.#destroyed || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return
        if (width === this.#size.width && height === this.#size.height) return
        this.#size = { width, height }
        this.#fitScale = calcFitScale(this.#imageNaturalSize, this.#size)
        this.#onResize?.(this.#size)
    }

    #reconcileMountedSize() {
        const element = this.#el
        if (this.#destroyed || !element.isConnected) return
        // Read layout CSS pixels, not the transformed bounding rectangle.
        // Leave hidden or unresolved boxes (and host scrollbars/gutters)
        // to the native observer. It also refines serialized CSS fractions.
        let width, height
        try {
            if (!element.getClientRects?.()?.length) return
            const style = element.ownerDocument.defaultView?.getComputedStyle(element)
            if (!style || ['auto', 'scroll'].includes(style.overflowX)
                || ['auto', 'scroll'].includes(style.overflowY)
                || style.scrollbarGutter?.includes('stable')) return
            const px = value => value?.endsWith('px') ? Number.parseFloat(value) : NaN
            width = px(style.width)
            height = px(style.height)
            if (style.boxSizing === 'border-box') {
                width -= px(style.paddingLeft) + px(style.paddingRight) + px(style.borderLeftWidth) + px(style.borderRightWidth)
                height -= px(style.paddingTop) + px(style.paddingBottom) + px(style.borderTopWidth) + px(style.borderBottomWidth)
            }
        } catch {
            // Some partial DOM implementations do not expose resolved sizes.
            return
        }
        this.#applySize(width, height)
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
        this.#reconcileMountedSize()
    }

    destroy() {
        if (this.#destroyed) return
        this.#destroyed = true
        const observer = this.#resizeObserver
        this.#resizeObserver = null
        this.#onResize = null
        const errors = []
        try { observer?.disconnect() } catch (error) { errors.push(error) }
        try { this.#shape.destroy() } catch (error) { errors.push(error) }
        try { this.#el.remove() } catch (error) { errors.push(error) }
        if (errors.length === 1) throw errors[0]
        if (errors.length) throw new AggregateError(errors, 'Failed to release cropper viewport')
    }
}
