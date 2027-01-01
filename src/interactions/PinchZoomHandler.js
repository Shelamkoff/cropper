import { viewportCoordinates } from './coordinates.js'
import { clamp } from '../utils.js'

/** @typedef {{ distance: number, midpoint: {x: number, y: number}, transform: import('../types.d.ts').Transform }} PinchSample */

/** @param {import('../types.d.ts').Transform} transform */
function snapshot({ x, y, scale, rotation }) {
    return { x, y, scale, rotation }
}

/**
 * Pinch-to-zoom interaction for touch devices.
 * Tracks two touch points, calculates distance ratio for zoom
 * and midpoint delta for pan.
 *
 * @implements {import('../types.d.ts').IInteractionHandler}
 */
export class PinchZoomHandler {
    /** @type {{ ctx: import('../types.d.ts').InteractionContext } | null} */ #attachment = null
    /** @type {PinchSample | null} */ #start = null
    /** @type {PinchSample | null} */ #last = null
    /** @type {boolean} */ #active = false
    /** @type {number[]} */ #identifiers = []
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
        this.#attachment = { ctx }
        const el = ctx.viewportElement
        el.addEventListener('touchstart', this.#onTouchStart, { passive: false })
        el.addEventListener('touchmove', this.#onTouchMove, { passive: false })
        el.addEventListener('touchend', this.#onTouchEnd)
        el.addEventListener('touchcancel', this.#onTouchEnd)
    }

    detach() {
        if (!this.#attachment) return
        const el = this.#attachment.ctx.viewportElement
        el.removeEventListener('touchstart', this.#onTouchStart)
        el.removeEventListener('touchmove', this.#onTouchMove)
        el.removeEventListener('touchend', this.#onTouchEnd)
        el.removeEventListener('touchcancel', this.#onTouchEnd)
        this.#attachment = null
        this.#active = false
    }

    /** @param {TouchEvent} e */
    #handleStart(e) {
        if (!this.enabled || !this.#attachment || e.touches.length < 2) return
        if (e.defaultPrevented) {
            this.#active = false
            return
        }
        const attachment = this.#attachment
        const { ctx } = attachment
        const pair = this.#measure(e, ctx)
        if (!this.enabled || this.#attachment !== attachment) return
        if (pair?.retained) {
            e.preventDefault()
            return
        }
        this.#active = !!pair && pair.distance > 0
        if (!pair || !this.#active) return
        e.preventDefault()
        const transform = snapshot(ctx.getTransform())
        if (!this.#active || this.#attachment !== attachment) return
        this.#identifiers = pair.identifiers
        this.#start = {
            distance: pair.distance, midpoint: pair.midpoint,
            transform,
        }
        this.#last = this.#start
    }

    /** @param {TouchEvent} e */
    #handleMove(e) {
        if (!this.#active || !this.#start || !this.#last || !this.#attachment || e.defaultPrevented || e.touches.length < 2) return
        const attachment = this.#attachment
        const { ctx } = attachment
        const pair = this.#measure(e, ctx)
        if (!this.enabled || this.#attachment !== attachment) return
        if (!pair) {
            this.#active = false
            return
        }
        e.preventDefault()
        const { distance, midpoint } = pair

        const { limits } = ctx
        const current = snapshot(ctx.getTransform())
        if (!this.#active || this.#attachment !== attachment) return
        const last = this.#last
        // A wheel or programmatic edit between touch events moves the pivot.
        if (current.scale !== last.transform.scale || current.x !== last.transform.x || current.y !== last.transform.y) {
            this.#start = {
                distance: last.distance || distance || this.#start.distance,
                midpoint: last.midpoint, transform: current,
            }
        }

        const start = this.#start
        const ratio = distance / start.distance
        const newScale = clamp(start.transform.scale * ratio, limits.minScale, limits.maxScale)
        const actualRatio = newScale / start.transform.scale

        // Keep the pivot under the moving midpoint, even at the zoom limits.
        const next = {
            x: midpoint.x - (start.midpoint.x - start.transform.x) * actualRatio,
            y: midpoint.y - (start.midpoint.y - start.transform.y) * actualRatio,
            scale: newScale,
            rotation: current.rotation,
        }
        if (!this.#active || this.#attachment !== attachment) return
        this.#last = { distance, midpoint, transform: next }
        ctx.setTransform(next)
    }

    /** @param {TouchEvent} e */
    #handleEnd(e) {
        if (this.#active && e.type !== 'touchcancel' && e.touches.length >= 2) {
            this.#handleStart(e)
            return
        }
        this.#active = false
    }

    /** @param {TouchEvent} event @param {import('../types.d.ts').InteractionContext} ctx */
    #measure(event, ctx) {
        // touches spans the document. The two contacts may start on
        // different descendants, so targetTouches is too narrow.
        const viewport = ctx.viewportElement
        let assigned = null
        const touches = Array.from(event.touches).filter(({ target }) => {
            if (!target || viewport.contains(target)) return true
            // A contact on assigned light DOM is delivered to the viewport
            // through its slot, although contains() is false. Consult only
            // slots in this viewport's own tree, not sibling slots or nested
            // shadow roots. assignedSlot itself hides closed-root assignments.
            assigned ??= viewport.getRootNode?.()?.host
                ? Array.from(viewport.querySelectorAll('slot'))
                    .flatMap(slot => slot.assignedNodes({ flatten: true }))
                : []
            return assigned.some(node => node === target || node.contains(target))
        })
        if (touches.length < 2) return null
        // TouchList order is not stable. Keep the original pair when an
        // unrelated finger arrives, moves or leaves, then rebase on handoff.
        const tracked = this.#active && this.#identifiers.length
            ? touches.filter(touch => this.#identifiers.includes(touch.identifier))
            : []
        const retained = tracked.length === 2
        const [first, second] = retained ? tracked : touches
        const identifiers = first.identifier !== second.identifier ? [first.identifier, second.identifier] : []
        const local = viewportCoordinates(ctx)
        const a = local(first)
        const b = local(second)
        return {
            identifiers, retained,
            distance: Math.hypot(a.x - b.x, a.y - b.y),
            midpoint: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        }
    }
}
