import { clamp } from '../utils.js'

/**
 * Wheel-based zoom interaction — zooms toward the cursor position.
 *
 * @implements {import('../types.d.ts').IInteractionHandler}
 */
export class WheelZoomHandler {
    /** @type {import('../types.d.ts').InteractionContext | null} */ #ctx = null
    /** @type {number} */ #zoomFactor
    enabled = true

    /** @type {(e: WheelEvent) => void} */ #onWheel

    /**
     * @param {{ zoomFactor?: number }} [opts]
     */
    constructor(opts) {
        this.#zoomFactor = opts?.zoomFactor ?? 0.08
        if (!Number.isFinite(this.#zoomFactor) || this.#zoomFactor <= 0 || this.#zoomFactor >= 1) {
            throw new RangeError('zoomFactor must be between 0 and 1')
        }
        this.#onWheel = this.#handleWheel.bind(this)
    }

    /**
     * @param {import('../types.d.ts').InteractionContext} ctx
     */
    attach(ctx) {
        this.detach()
        this.#ctx = ctx
        ctx.viewportElement.addEventListener('wheel', this.#onWheel, { passive: false })
    }

    detach() {
        if (!this.#ctx) return
        this.#ctx.viewportElement.removeEventListener('wheel', this.#onWheel)
        this.#ctx = null
    }

    /** @param {WheelEvent} e */
    #handleWheel(e) {
        if (!this.enabled || !this.#ctx || e.defaultPrevented || e.deltaY === 0) return
        e.preventDefault()

        const t = this.#ctx.getTransform()
        const { limits } = this.#ctx
        const multiplier = e.deltaY > 0 ? (1 - this.#zoomFactor) : (1 + this.#zoomFactor)
        const newScale = clamp(t.scale * multiplier, limits.minScale, limits.maxScale)

        // Zoom toward cursor
        const rect = this.#ctx.viewportElement.getBoundingClientRect()
        const pivotX = e.clientX - rect.left
        const pivotY = e.clientY - rect.top

        const ratio = newScale / t.scale
        this.#ctx.setTransform({
            x: pivotX - (pivotX - t.x) * ratio,
            y: pivotY - (pivotY - t.y) * ratio,
            scale: newScale,
            rotation: t.rotation,
        })
    }
}
