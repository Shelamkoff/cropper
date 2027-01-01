import { clamp } from '../utils.js'

/**
 * Pinch-to-zoom interaction for touch devices.
 * Tracks two touch points, calculates distance ratio for zoom
 * and midpoint delta for pan.
 *
 * @implements {import('../types.d.ts').IInteractionHandler}
 */
export class PinchZoomHandler {
    /** @type {import('../types.d.ts').InteractionContext | null} */ #ctx = null
    /** @type {number} */ #startDist = 0
    /** @type {number} */ #startScale = 1
    /** @type {{ x: number, y: number }} */ #startMid = { x: 0, y: 0 }
    /** @type {{ x: number, y: number }} */ #startOffset = { x: 0, y: 0 }
    /** @type {boolean} */ #active = false
    #enabled = true

    get enabled() { return this.#enabled }
    set enabled(value) {
        this.#enabled = value
        if (!value) this.#active = false
    }

    /** @type {(e: TouchEvent) => void} */ #onTouchStart
    /** @type {(e: TouchEvent) => void} */ #onTouchMove
    /** @type {(e: TouchEvent) => void} */ #onTouchEnd

    constructor() {
        this.#onTouchStart = this.#handleStart.bind(this)
        this.#onTouchMove = this.#handleMove.bind(this)
        this.#onTouchEnd = this.#handleEnd.bind(this)
    }

    /**
     * @param {import('../types.d.ts').InteractionContext} ctx
     */
    attach(ctx) {
        this.detach()
        this.#ctx = ctx
        const el = ctx.viewportElement
        el.addEventListener('touchstart', this.#onTouchStart, { passive: false })
        el.addEventListener('touchmove', this.#onTouchMove, { passive: false })
        el.addEventListener('touchend', this.#onTouchEnd)
        el.addEventListener('touchcancel', this.#onTouchEnd)
    }

    detach() {
        if (!this.#ctx) return
        const el = this.#ctx.viewportElement
        el.removeEventListener('touchstart', this.#onTouchStart)
        el.removeEventListener('touchmove', this.#onTouchMove)
        el.removeEventListener('touchend', this.#onTouchEnd)
        el.removeEventListener('touchcancel', this.#onTouchEnd)
        this.#ctx = null
        this.#active = false
    }

    /** @param {TouchEvent} e */
    #handleStart(e) {
        if (!this.enabled || !this.#ctx || e.touches.length < 2) return
        e.preventDefault()
        this.#active = true

        const rect = this.#ctx.viewportElement.getBoundingClientRect()
        const t1 = e.touches[0]
        const t2 = e.touches[1]

        this.#startDist = this.#distance(t1, t2)
        if (this.#startDist <= 0) {
            this.#active = false
            return
        }
        this.#startMid = this.#midpoint(t1, t2, rect)

        const t = this.#ctx.getTransform()
        this.#startScale = t.scale
        this.#startOffset = { x: t.x, y: t.y }
    }

    /** @param {TouchEvent} e */
    #handleMove(e) {
        if (!this.#active || !this.#ctx || e.touches.length < 2) return
        e.preventDefault()

        const rect = this.#ctx.viewportElement.getBoundingClientRect()
        const t1 = e.touches[0]
        const t2 = e.touches[1]

        const dist = this.#distance(t1, t2)
        const mid = this.#midpoint(t1, t2, rect)
        const { limits } = this.#ctx

        const ratio = dist / this.#startDist
        const newScale = clamp(this.#startScale * ratio, limits.minScale, limits.maxScale)
        const actualRatio = newScale / this.#startScale

        // Pan: midpoint movement + zoom pivot adjustment
        const dx = mid.x - this.#startMid.x
        const dy = mid.y - this.#startMid.y

        this.#ctx.setTransform({
            x: this.#startMid.x - (this.#startMid.x - this.#startOffset.x) * actualRatio + dx,
            y: this.#startMid.y - (this.#startMid.y - this.#startOffset.y) * actualRatio + dy,
            scale: newScale,
            rotation: this.#ctx.getTransform().rotation,
        })
    }

    /** @param {TouchEvent} e */
    #handleEnd(e) {
        if (this.#active && e.type !== 'touchcancel' && e.touches.length >= 2) {
            this.#handleStart(e)
            return
        }
        this.#active = false
    }

    /**
     * @param {Touch} a
     * @param {Touch} b
     * @returns {number}
     */
    #distance(a, b) {
        return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
    }

    /**
     * @param {Touch} a
     * @param {Touch} b
     * @param {DOMRect} rect
     * @returns {{ x: number, y: number }}
     */
    #midpoint(a, b, rect) {
        return {
            x: (a.clientX + b.clientX) / 2 - rect.left,
            y: (a.clientY + b.clientY) / 2 - rect.top,
        }
    }
}
