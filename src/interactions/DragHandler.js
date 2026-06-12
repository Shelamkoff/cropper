/**
 * Drag/pan interaction — pointer-based with capture.
 *
 * @implements {import('../types.d.ts').IInteractionHandler}
 */
export class DragHandler {
    /** @type {import('../types.d.ts').InteractionContext | null} */ #ctx = null
    /** @type {boolean} */ #dragging = false
    /** @type {number} */ #startX = 0
    /** @type {number} */ #startY = 0
    /** @type {number} */ #startTx = 0
    /** @type {number} */ #startTy = 0
    enabled = true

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
        this.#ctx = ctx
        const el = ctx.viewportElement
        el.addEventListener('pointerdown', this.#onDown)
        el.addEventListener('pointermove', this.#onMove)
        el.addEventListener('pointerup', this.#onUp)
        el.addEventListener('pointercancel', this.#onUp)
    }

    detach() {
        if (!this.#ctx) return
        const el = this.#ctx.viewportElement
        el.removeEventListener('pointerdown', this.#onDown)
        el.removeEventListener('pointermove', this.#onMove)
        el.removeEventListener('pointerup', this.#onUp)
        el.removeEventListener('pointercancel', this.#onUp)
        this.#ctx = null
        this.#dragging = false
    }

    /** @param {PointerEvent} e */
    #handleDown(e) {
        if (!this.enabled || !this.#ctx || e.button !== 0) return
        this.#dragging = true
        this.#startX = e.clientX
        this.#startY = e.clientY
        const t = this.#ctx.getTransform()
        this.#startTx = t.x
        this.#startTy = t.y
        this.#ctx.viewportElement.setPointerCapture(e.pointerId)
        e.preventDefault()
    }

    /** @param {PointerEvent} e */
    #handleMove(e) {
        if (!this.#dragging || !this.#ctx) return
        const dx = e.clientX - this.#startX
        const dy = e.clientY - this.#startY
        const t = this.#ctx.getTransform()
        this.#ctx.setTransform({
            x: this.#startTx + dx,
            y: this.#startTy + dy,
            scale: t.scale,
            rotation: t.rotation,
        })
    }

    /** @param {PointerEvent} _e */
    #handleUp(_e) {
        this.#dragging = false
    }
}
