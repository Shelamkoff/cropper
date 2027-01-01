import { viewportCoordinates } from './coordinates.js'

const POINTER_CONTROL = [
    'button', 'input', 'textarea', 'select', 'option', 'label', 'a[href]', 'summary',
    'audio[controls]', 'video[controls]',
    '[contenteditable]:not([contenteditable="false"])',
    '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]',
    '[role="switch"]', '[role="textbox"]', '[role="searchbox"]', '[role="slider"]',
    '[role="spinbutton"]', '[role="combobox"]', '[role="listbox"]', '[role="option"]',
    '[role="tab"]', '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]',
    '[role="scrollbar"]',
].join(', ')

/** @param {HTMLElement} element @param {number} pointerId */
function releaseCapture(element, pointerId) {
    try {
        if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId)
    } catch { /* capture may already be released */ }
}

/**
 * Drag/pan interaction — pointer-based with capture.
 *
 * @implements {import('../types.d.ts').IInteractionHandler}
 */
export class DragHandler {
    /** @type {import('../types.d.ts').InteractionContext | null} */ #ctx = null
    /** @type {{ element: HTMLElement, pointerId: number, trackButtons: boolean } | null} */ #drag = null
    /** @type {number} */ #lastX = 0
    /** @type {number} */ #lastY = 0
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
        el.removeEventListener('pointerdown', this.#onDown)
        el.removeEventListener('pointermove', this.#onMove)
        el.removeEventListener('pointerup', this.#onUp)
        el.removeEventListener('pointercancel', this.#onUp)
        el.removeEventListener('lostpointercapture', this.#onUp)
        this.#ctx = null
        // Releasing capture can synchronously dispatch another press.
        this.#cancelDrag()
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
        if (e.defaultPrevented || this.#drag) return
        const ctx = this.#ctx
        // Custom masks can contain native and ARIA controls. Do not steal
        // their initial press, including a control in an open shadow root.
        for (const node of e.composedPath()) {
            if (node === ctx.viewportElement) break
            if (node.matches?.(POINTER_CONTROL)) return
        }
        if (!this.enabled || this.#ctx !== ctx || e.defaultPrevented || this.#drag) return
        const drag = {
            element: ctx.viewportElement,
            pointerId: e.pointerId,
            // Some synthetic pointer streams do not supply a button mask.
            trackButtons: (e.pointerType === 'mouse' || e.pointerType === 'pen') && (e.buttons & 1) !== 0,
        }
        this.#drag = drag
        const point = viewportCoordinates(ctx)(e)
        if (this.#drag !== drag) return
        this.#lastX = point.x
        this.#lastY = point.y
        try {
            drag.element.setPointerCapture(drag.pointerId)
        } catch {
            // The pointer or viewport can disappear during pointerdown.
            if (this.#drag === drag) this.#cancelDrag()
            return
        }
        // A capture hook can disable or detach this handler before returning.
        if (this.#drag !== drag) {
            if (this.#drag?.element !== drag.element || this.#drag.pointerId !== drag.pointerId) {
                releaseCapture(drag.element, drag.pointerId)
            }
            return
        }
        // Capture can be declined without throwing. A release outside the
        // viewport or focus loss must still end the gesture.
        this.#dragDocument = drag.element.ownerDocument
        this.#dragDocument?.addEventListener('pointerup', this.#onUp, true)
        this.#dragDocument?.addEventListener('pointercancel', this.#onUp, true)
        this.#dragDocument?.defaultView?.addEventListener('blur', this.#onBlur)
        e.preventDefault()
    }

    /** @param {PointerEvent} e */
    #handleMove(e) {
        const drag = this.#drag
        if (!drag || !this.#ctx || e.pointerId !== drag.pointerId) return
        // A mouse-button or pen-tip release can leave a secondary button
        // pressed, so pointerup may not fire until the final release.
        if (drag.trackButtons && (e.buttons & 1) === 0) {
            this.#cancelDrag()
            return
        }
        const point = viewportCoordinates(this.#ctx)(e)
        if (this.#drag !== drag) return
        const dx = point.x - this.#lastX
        const dy = point.y - this.#lastY
        // Zoom and other controls may have moved the crop since the last event.
        this.#lastX = point.x
        this.#lastY = point.y
        // Rebase on consumed movement without applying its delta to the crop.
        if (e.defaultPrevented) return
        const { x, y, scale, rotation } = this.#ctx.getTransform()
        if (this.#drag !== drag) return
        this.#ctx.setTransform({ x: x + dx, y: y + dy, scale, rotation })
    }

    /** @param {PointerEvent} e */
    #handleUp(e) {
        if (e.pointerId !== this.#drag?.pointerId) return
        if (e.type === 'lostpointercapture' && e.target !== this.#ctx?.viewportElement) return
        this.#cancelDrag()
    }

    #cancelDrag() {
        this.#dragDocument?.removeEventListener('pointerup', this.#onUp, true)
        this.#dragDocument?.removeEventListener('pointercancel', this.#onUp, true)
        this.#dragDocument?.defaultView?.removeEventListener('blur', this.#onBlur)
        this.#dragDocument = null
        const drag = this.#drag
        this.#drag = null
        if (drag) releaseCapture(drag.element, drag.pointerId)
    }
}
