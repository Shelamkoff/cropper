import { viewportCoordinates } from './coordinates.js'

/**
 * Drag/pan interaction — pointer-based with capture.
 *
 * @implements {import('../types.d.ts').IInteractionHandler}
 */
export class DragHandler {
    /** @type {import('../types.d.ts').InteractionContext | null} */ #ctx = null
    /** @type {boolean} */ #dragging = false
    /** @type {number} */ #lastX = 0
    /** @type {number} */ #lastY = 0
    /** @type {number | null} */ #pointerId = null
    #enabled = true
    /** @type {Document | null} */ #dragDocument = null
    #onBlur = () => this.#cancelDrag()

    get enabled() { return this.#enabled }

    set enabled(value) {
        this.#enabled = value
        if (!value) this.#cancelDrag()
    }

    // Bound listeners for cleanup
    /** @type {(e: PointerEvent) => void} */ #onDown
    /** @type {(e: PointerEvent) => void} */ #onMove
    /** @type {(e: PointerEvent) => void} */ #onUp

    constructor() {
        this.#onDown = this.#handleDown.bind(this)
        this.#onMove = this.#handleMove.bind(this)
        this.#onUp = this.#handleUp.bind(this)
    }

    /**
     * @param {import('../types.d.ts').InteractionContext} ctx
     */
    attach(ctx) {
        this.detach()
        this.#ctx = ctx
        const el = ctx.viewportElement
        el.addEventListener('pointerdown', this.#onDown)
        el.addEventListener('pointermove', this.#onMove)
        el.addEventListener('pointerup', this.#onUp)
        el.addEventListener('pointercancel', this.#onUp)
        el.addEventListener('lostpointercapture', this.#onUp)
    }

    detach() {
        if (!this.#ctx) return
        const el = this.#ctx.viewportElement
        this.#cancelDrag()
        el.removeEventListener('pointerdown', this.#onDown)
        el.removeEventListener('pointermove', this.#onMove)
        el.removeEventListener('pointerup', this.#onUp)
        el.removeEventListener('pointercancel', this.#onUp)
        el.removeEventListener('lostpointercapture', this.#onUp)
        this.#ctx = null
    }

    /** @param {PointerEvent} e */
    #handleDown(e) {
        if (!this.enabled || !this.#ctx || e.button !== 0) return
        if (e.pointerType === 'touch' && !e.isPrimary) {
            // A second touch hands control to PinchZoomHandler. Leaving the
            // primary drag active would make both handlers write transforms.
            this.#cancelDrag()
            return
        }
        if (e.defaultPrevented || this.#dragging) return
        this.#dragging = true
        this.#pointerId = e.pointerId
        const point = viewportCoordinates(this.#ctx)(e)
        this.#lastX = point.x
        this.#lastY = point.y
        try {
            this.#ctx.viewportElement.setPointerCapture(e.pointerId)
        } catch {
            // The pointer or viewport can disappear during pointerdown.
            this.#cancelDrag()
            return
        }
        // Capture can be declined without throwing. A release outside the
        // viewport or focus loss must still end the gesture.
        this.#dragDocument = this.#ctx.viewportElement.ownerDocument
        this.#dragDocument?.addEventListener('pointerup', this.#onUp, true)
        this.#dragDocument?.addEventListener('pointercancel', this.#onUp, true)
        this.#dragDocument?.defaultView?.addEventListener('blur', this.#onBlur)
        e.preventDefault()
    }

    /** @param {PointerEvent} e */
    #handleMove(e) {
        if (!this.#dragging || !this.#ctx || e.pointerId !== this.#pointerId) return
        const point = viewportCoordinates(this.#ctx)(e)
        const dx = point.x - this.#lastX
        const dy = point.y - this.#lastY
        // Zoom and other controls may have moved the crop since the last event.
        this.#lastX = point.x
        this.#lastY = point.y
        const t = this.#ctx.getTransform()
        this.#ctx.setTransform({
            x: t.x + dx,
            y: t.y + dy,
            scale: t.scale,
            rotation: t.rotation,
        })
    }

    /** @param {PointerEvent} e */
    #handleUp(e) {
        if (e.pointerId !== this.#pointerId) return
        if (e.type === 'lostpointercapture' && e.target !== this.#ctx?.viewportElement) return
        this.#cancelDrag()
    }

    #cancelDrag() {
        this.#dragDocument?.removeEventListener('pointerup', this.#onUp, true)
        this.#dragDocument?.removeEventListener('pointercancel', this.#onUp, true)
        this.#dragDocument?.defaultView?.removeEventListener('blur', this.#onBlur)
        this.#dragDocument = null
        if (this.#ctx && this.#pointerId !== null) {
            const el = this.#ctx.viewportElement
            try {
                if (el.hasPointerCapture?.(this.#pointerId)) el.releasePointerCapture(this.#pointerId)
            } catch { /* capture may already be released */ }
        }
        this.#dragging = false
        this.#pointerId = null
    }
}
