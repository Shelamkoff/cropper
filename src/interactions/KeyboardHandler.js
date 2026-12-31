import { clamp } from '../utils.js'

/** A custom scroll region owns native arrows only on its scrollable axis. */
function ownsArrowScroll(element, axis) {
    const horizontal = axis === 'x'
    const hasOverflow = horizontal ? element.scrollWidth > element.clientWidth
        : element.scrollHeight > element.clientHeight
    if (!hasOverflow) return false
    const style = element.ownerDocument?.defaultView?.getComputedStyle?.(element)
    const overflow = horizontal ? style?.overflowX : style?.overflowY
    // Keep ownership even at a scroll boundary (including RTL scroll positions).
    return overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay'
}

/**
 * Keyboard interaction — arrows for pan, +/- for zoom, R for rotate.
 *
 * @implements {import('../types.d.ts').IInteractionHandler}
 */
export class KeyboardHandler {
    /** @type {{ ctx: import('../types.d.ts').InteractionContext } | null} */ #attachment = null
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
        this.#attachment = { ctx }
        ctx.viewportElement.addEventListener('keydown', this.#onKeyDown)
    }

    detach() {
        if (!this.#attachment) return
        this.#attachment.ctx.viewportElement.removeEventListener('keydown', this.#onKeyDown)
        this.#attachment = null
    }

    /** @param {KeyboardEvent} e */
    #handleKeyDown(e) {
        const attachment = this.#attachment
        const ctx = attachment?.ctx
        if (!this.enabled || !ctx || e.defaultPrevented || e.isComposing || e.keyCode === 229) return
        if (e.altKey || e.ctrlKey || e.metaKey) return
        const scrollAxis = ['ArrowLeft', 'ArrowRight'].includes(e.key) ? 'x'
            : ['ArrowUp', 'ArrowDown'].includes(e.key) ? 'y' : null
        // Custom masks can contain editable or native media controls, including inside a
        // shadow root whose host is the retargeted event target.
        for (const node of e.composedPath()) {
            if (node === ctx.viewportElement) break
            if (node.matches?.('input, textarea, select, audio[controls], video[controls], [contenteditable]:not([contenteditable="false" i])')) return
            const roles = node.getAttribute?.('role')
            if (roles && /(?:^|\s)(?:textbox|searchbox|combobox|listbox|slider|spinbutton|tab|tablist|radio|radiogroup)(?:\s|$)/i.test(roles)) return
            if (scrollAxis && ownsArrowScroll(node, scrollAxis)) return
        }

        // TransformState exposes its coordinates through prototype getters.
        const { x, y, scale, rotation, ...extra } = ctx.getTransform()
        const t = { ...extra, x, y, scale, rotation }
        if (!this.enabled || this.#attachment !== attachment) return
        const { limits } = ctx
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
                const step = e.key === '-' ? -this.#zoomStep : this.#zoomStep
                const ns = clamp(t.scale + step, limits.minScale, limits.maxScale)
                const cx = ctx.viewportSize.width / 2
                const cy = ctx.viewportSize.height / 2
                const r = ns / t.scale
                next = { ...t, scale: ns, x: cx - (cx - t.x) * r, y: cy - (cy - t.y) * r }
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

        if (next && this.enabled && this.#attachment === attachment) {
            e.preventDefault()
            ctx.setTransform(next)
        }
    }
}
