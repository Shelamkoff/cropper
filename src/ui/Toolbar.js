import { clamp } from '../utils.js'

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

/**
 * Toolbar UI — zoom slider, zoom buttons, rotate buttons, reset button.
 */
export class Toolbar {
    /** @type {HTMLElement} */ #el
    /** @type {HTMLInputElement} */ #slider
    /** @type {import('../types.d.ts').TransformLimits} */ #limits
    /** @type {Partial<import('../types.d.ts').CropperLocale>} */ #locale
    /** @type {AbortController} */ #listenerController = new AbortController()
    /** @type {boolean} */ #destroyed = false

    /** @type {((action: string, value?: number) => void) | null} */
    #onAction = null

    /**
     * @param {{
     *   limits: import('../types.d.ts').TransformLimits,
     *   locale?: Partial<import('../types.d.ts').CropperLocale>,
     * }} params
     */
    constructor({ limits, locale }) {
        if (!limits || !Number.isFinite(limits.minScale) || !Number.isFinite(limits.maxScale)
            || limits.minScale <= 0 || limits.maxScale < limits.minScale) {
            throw new RangeError('limits must satisfy 0 < minScale <= maxScale')
        }
        this.#limits = limits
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
        zoomOutBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M4 8h8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
        zoomGroup.appendChild(zoomOutBtn)

        this.#slider = document.createElement('input')
        this.#slider.type = 'range'
        this.#slider.className = 'oe-cropper-toolbar__slider'
        this.#slider.min = String(limits.minScale)
        this.#slider.max = String(limits.maxScale)
        this.#slider.step = '0.01'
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
        zoomInBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 4v8M4 8h8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
        zoomGroup.appendChild(zoomInBtn)

        this.#el.appendChild(zoomGroup)

        // Rotate group (only if rotation enabled)
        if (limits.allowRotation) {
            const rotateGroup = this.#createGroup()

            const rotateLeftBtn = this.#createButton(
                this.#t('rotateLeft'),
                'oe-cropper-toolbar__btn--rotate-left',
                () => this.#onAction?.('rotateLeft'),
            )
            rotateLeftBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M2 7a6 6 0 1 1 1.5 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M2 3v4h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            rotateGroup.appendChild(rotateLeftBtn)

            const rotateRightBtn = this.#createButton(
                this.#t('rotateRight'),
                'oe-cropper-toolbar__btn--rotate-right',
                () => this.#onAction?.('rotateRight'),
            )
            rotateRightBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M14 7a6 6 0 1 0-1.5 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M14 3v4h-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            rotateGroup.appendChild(rotateRightBtn)

            this.#el.appendChild(rotateGroup)
        }

        // Reset button
        const resetBtn = this.#createButton(
            this.#t('reset'),
            'oe-cropper-toolbar__btn--reset',
            () => this.#onAction?.('reset'),
        )
        resetBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M2 2v5h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 10a5.5 5.5 0 1 0 1-5.5L2 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
        this.#el.appendChild(resetBtn)
    }

    /** The toolbar DOM element. */
    get element() { return this.#el }

    /**
     * Set the action callback.
     *
     * @param {(action: string, value?: number) => void} fn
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
        return this.#locale[key] ?? DEFAULT_LOCALE[key]
    }

    /**
     * @returns {HTMLElement}
     */
    #createGroup() {
        const group = document.createElement('div')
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
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = `oe-cropper-toolbar__btn ${className}`
        btn.title = title
        btn.setAttribute('aria-label', title)
        btn.addEventListener('click', onClick, { signal: this.#listenerController.signal })
        return btn
    }
}
