import { viewportCoordinates } from './coordinates.js'
import { clamp } from '../utils.js'

/**
 * Wheel-based zoom interaction — zooms toward the cursor position.
 *
 * @implements {import('../types.d.ts').IInteractionHandler}
 */
export class WheelZoomHandler {
    /** @type {{ ctx: import('../types.d.ts').InteractionContext } | null} */ #attachment = null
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
        this.#attachment = { ctx }
        ctx.viewportElement.addEventListener('wheel', this.#onWheel, { passive: false })
    }

    detach() {
        if (!this.#attachment) return
        this.#attachment.ctx.viewportElement.removeEventListener('wheel', this.#onWheel)
        this.#attachment = null
    }

    /** @param {WheelEvent} e */
    #handleWheel(e) {
        const attachment = this.#attachment
        const ctx = attachment?.ctx
        if (!this.enabled || !ctx || e.defaultPrevented || e.deltaY === 0) return
        e.preventDefault()

        const { x, y, scale, rotation } = ctx.getTransform()
        if (!this.enabled || this.#attachment !== attachment) return
        const { limits } = ctx
        const multiplier = e.deltaY > 0 ? (1 - this.#zoomFactor) : (1 + this.#zoomFactor)
        const newScale = clamp(scale * multiplier, limits.minScale, limits.maxScale)

        // Zoom toward cursor
        const { x: pivotX, y: pivotY } = viewportCoordinates(ctx)(e)

        const ratio = newScale / scale
        if (!this.enabled || this.#attachment !== attachment) return
        ctx.setTransform({
            x: pivotX - (pivotX - x) * ratio,
            y: pivotY - (pivotY - y) * ratio,
            scale: newScale,
            rotation,
        })
    }
}
