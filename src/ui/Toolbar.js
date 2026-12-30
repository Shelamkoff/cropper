import { clamp } from '../utils.js'
import { actionLabel } from '../options.js'

/** @type {import('../types.d.ts').CropperLocale} */
const DEFAULT_LOCALE = {
    confirm: 'Apply',
    cancel: 'Cancel',
    title: 'Crop image',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    rotateLeft: 'Rotate left',
    rotateRight: 'Rotate right',
    reset: 'Reset',
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/** @param {HTMLButtonElement} button @param {Array<[string, boolean?]>} paths */
function appendToolbarIcon(button, paths) {
    const document = button.ownerDocument
    const svg = document.createElementNS(SVG_NS, 'svg')
    for (const [name, value] of Object.entries({
        width: '16', height: '16', viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': 'true', focusable: 'false',
    })) svg.setAttribute(name, value)
    for (const [d, rounded] of paths) {
        const path = document.createElementNS(SVG_NS, 'path')
        path.setAttribute('d', d)
        path.setAttribute('stroke', 'currentColor')
        path.setAttribute('stroke-width', '1.5')
        path.setAttribute('stroke-linecap', 'round')
        if (rounded) path.setAttribute('stroke-linejoin', 'round')
        svg.appendChild(path)
    }
    button.appendChild(svg)
}

/**
 * Toolbar UI — zoom slider, zoom buttons, rotate buttons, reset button.
 */
export class Toolbar {
    /** @type {HTMLElement} */ #el
    /** @type {HTMLInputElement} */ #slider
    /** @type {import('../types.d.ts').TransformLimits} */ #limits
    /** @type {Partial<import('../types.d.ts').CropperLocale>} */ #locale
    /** @type {AbortController} */ #listenerController
    /** @type {boolean} */ #destroyed = false

    /** @type {((this: Toolbar, action: string, value?: number) => void) | null} */
    #onAction = null

    /**
     * @param {{
     *   limits: import('../types.d.ts').TransformLimits,
     *   locale?: Partial<import('../types.d.ts').CropperLocale>,
     * }} params
     */
    constructor({ limits, locale, ownerDocument = globalThis.document }) {
        const document = ownerDocument
        this.#listenerController = new document.defaultView.AbortController()
        const minScale = limits && limits.minScale
        const maxScale = limits && Number.isFinite(minScale) ? limits.maxScale : undefined
        if (!limits || !Number.isFinite(minScale) || !Number.isFinite(maxScale)
            || minScale <= 0 || maxScale < minScale) {
            throw new RangeError('limits must satisfy 0 < minScale <= maxScale')
        }
        const allowRotation = limits.allowRotation
        // The native range and subsequent scale updates share the same limits.
        this.#limits = { minScale, maxScale, allowRotation }
        this.#locale = locale ?? {}

        this.#el = document.createElement('div')
        this.#el.className = 'oe-cropper-toolbar'

        // Zoom group
        const zoomGroup = this.#createGroup()

        const zoomOutBtn = this.#createButton(
            this.#t('zoomOut'),
            'oe-cropper-toolbar__btn--zoom-out',
            () => this.#onAction?.('zoomOut'),
        )
        appendToolbarIcon(zoomOutBtn, [['M4 8h8']])
        zoomGroup.appendChild(zoomOutBtn)

        this.#slider = document.createElement('input')
        this.#slider.type = 'range'
        this.#slider.className = 'oe-cropper-toolbar__slider'
        this.#slider.min = String(minScale)
        this.#slider.max = String(maxScale)
        this.#slider.step = '0.01'
        // A native range rounds off-grid values, including its maximum. Keep
        // the ordinary .01 step when both endpoints are reachable; otherwise
        // allow the full configured interval and native continuous input.
        this.#slider.value = String(maxScale)
        if (this.#slider.valueAsNumber !== maxScale) this.#slider.step = 'any'
        this.#slider.value = '1'
        this.#slider.setAttribute('aria-label', `${this.#t('zoomOut')} / ${this.#t('zoomIn')}`)
        this.#slider.addEventListener('input', () => {
            this.#onAction?.('zoom', parseFloat(this.#slider.value))
        }, { signal: this.#listenerController.signal })
        zoomGroup.appendChild(this.#slider)

        const zoomInBtn = this.#createButton(
            this.#t('zoomIn'),
            'oe-cropper-toolbar__btn--zoom-in',
            () => this.#onAction?.('zoomIn'),
        )
        appendToolbarIcon(zoomInBtn, [['M8 4v8M4 8h8']])
        zoomGroup.appendChild(zoomInBtn)

        this.#el.appendChild(zoomGroup)

        // Rotate group (only if rotation enabled)
        if (allowRotation) {
            const rotateGroup = this.#createGroup()

            const rotateLeftBtn = this.#createButton(
                this.#t('rotateLeft'),
                'oe-cropper-toolbar__btn--rotate-left',
                () => this.#onAction?.('rotateLeft'),
            )
            appendToolbarIcon(rotateLeftBtn, [['M2 7a6 6 0 1 1 1.5 4'], ['M2 3v4h4', true]])
            rotateGroup.appendChild(rotateLeftBtn)

            const rotateRightBtn = this.#createButton(
                this.#t('rotateRight'),
                'oe-cropper-toolbar__btn--rotate-right',
                () => this.#onAction?.('rotateRight'),
            )
            appendToolbarIcon(rotateRightBtn, [['M14 7a6 6 0 1 0-1.5 4'], ['M14 3v4h-4', true]])
            rotateGroup.appendChild(rotateRightBtn)

            this.#el.appendChild(rotateGroup)
        }

        // Reset button
        const resetBtn = this.#createButton(
            this.#t('reset'),
            'oe-cropper-toolbar__btn--reset',
            () => this.#onAction?.('reset'),
        )
        appendToolbarIcon(resetBtn, [['M2 2v5h5', true], ['M3 10a5.5 5.5 0 1 0 1-5.5L2 7']])
        this.#el.appendChild(resetBtn)
    }

    /** The toolbar DOM element. */
    get element() { return this.#el }

    /** The currently installed action callback, or null when unset. */
    get onAction() { return this.#onAction }

    /**
     * Set the action callback. Called with this toolbar as its receiver.
     *
     * @param {((this: Toolbar, action: string, value?: number) => void) | null} fn
     */
    set onAction(fn) { this.#onAction = fn }

    /**
     * Sync the slider with the current scale value.
     *
     * @param {number} scale
     */
    updateScale(scale) {
        this.#slider.value = String(clamp(scale, this.#limits.minScale, this.#limits.maxScale))
    }

    /** @param {boolean} disabled */
    setDisabled(disabled) {
        for (const control of this.#el.querySelectorAll('button, input')) {
            /** @type {HTMLButtonElement | HTMLInputElement} */ (control).disabled = disabled
        }
    }

    destroy() {
        if (this.#destroyed) return
        this.#destroyed = true
        this.#listenerController.abort()
        this.#onAction = null
        this.#el.remove()
    }

    /**
     * @param {keyof import('../types.d.ts').CropperLocale} key
     * @returns {string}
     */
    #t(key) {
        return actionLabel(this.#locale[key], DEFAULT_LOCALE[key])
    }

    /**
     * @returns {HTMLElement}
     */
    #createGroup() {
        const group = this.#el.ownerDocument.createElement('div')
        group.className = 'oe-cropper-toolbar__group'
        return group
    }

    /**
     * @param {string} title
     * @param {string} className
     * @param {() => void} onClick
     * @returns {HTMLButtonElement}
     */
    #createButton(title, className, onClick) {
        const btn = this.#el.ownerDocument.createElement('button')
        btn.type = 'button'
        btn.className = `oe-cropper-toolbar__btn ${className}`
        btn.title = title
        btn.setAttribute('aria-label', title)
        btn.addEventListener('click', onClick, { signal: this.#listenerController.signal })
        return btn
    }
}
