import { zoomAt } from '../TransformState.js'

/**
 * Keyboard interaction — arrows for pan, +/- for zoom, R for rotate.
 *
 * @implements {import('../types.d.ts').IInteractionHandler}
 */
export class KeyboardHandler {
    /** @type {import('../types.d.ts').InteractionContext | null} */ #ctx = null
    /** @type {number} */ #panStep
    /** @type {number} */ #zoomStep
    /** @type {number} */ #rotateStep
    enabled = true

    /** @type {(e: KeyboardEvent) => void} */ #onKeyDown

    /**
     * @param {{ panStep?: number, zoomStep?: number, rotateStep?: number }} [opts]
     */
    constructor(opts) {
        this.#panStep = opts?.panStep ?? 10
        this.#zoomStep = opts?.zoomStep ?? 0.1
        this.#rotateStep = opts?.rotateStep ?? 15
        if (!Number.isFinite(this.#panStep) || this.#panStep < 0) {
            throw new RangeError('panStep must be a non-negative finite number')
        }
        if (!Number.isFinite(this.#zoomStep) || this.#zoomStep <= 0) {
            throw new RangeError('zoomStep must be a positive finite number')
        }
        if (!Number.isFinite(this.#rotateStep) || this.#rotateStep < 0) {
            throw new RangeError('rotateStep must be a non-negative finite number')
        }
        this.#onKeyDown = this.#handleKeyDown.bind(this)
    }

    /**
     * @param {import('../types.d.ts').InteractionContext} ctx
     */
    attach(ctx) {
        this.detach()
        this.#ctx = ctx
        ctx.viewportElement.addEventListener('keydown', this.#onKeyDown)
    }

    detach() {
        if (!this.#ctx) return
        this.#ctx.viewportElement.removeEventListener('keydown', this.#onKeyDown)
        this.#ctx = null
    }

    /** @param {KeyboardEvent} e */
    #handleKeyDown(e) {
        if (!this.enabled || !this.#ctx || e.defaultPrevented || e.isComposing || e.keyCode === 229) return

        if (e.ctrlKey || e.metaKey || e.altKey) return
        const t = this.#ctx.getTransform()
        const { limits } = this.#ctx
        /** @type {import('../types.d.ts').Transform | null} */
        let next = null

        switch (e.key) {
            case 'ArrowLeft':
                next = { ...t, x: t.x - this.#panStep }
                break
            case 'ArrowRight':
                next = { ...t, x: t.x + this.#panStep }
                break
            case 'ArrowUp':
                next = { ...t, y: t.y - this.#panStep }
                break
            case 'ArrowDown':
                next = { ...t, y: t.y + this.#panStep }
                break
            case '+':
            case '=':
            case '-': {
                const { width, height } = this.#ctx.viewportSize
                const scale = t.scale + (e.key === '-' ? -this.#zoomStep : this.#zoomStep)
                next = zoomAt(t, scale, limits, width / 2, height / 2)
                break
            }
            case 'r':
                if (limits.allowRotation) next = { ...t, rotation: t.rotation + this.#rotateStep }
                break
            case 'R':
                if (limits.allowRotation) next = { ...t, rotation: t.rotation - this.#rotateStep }
                break
            default:
                return
        }

        if (next) {
            e.preventDefault()
            this.#ctx.setTransform(next)
        }
    }
}
