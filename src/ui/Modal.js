import { Cropper } from '../Cropper.js'
import { Toolbar } from './Toolbar.js'

/** @type {import('../types.d.ts').TransformLimits} */
const DEFAULT_LIMITS = { minScale: 0.2, maxScale: 10, allowRotation: false }

/**
 * Open a cropper in a modal dialog.
 * Backward-compatible with the legacy `openCropper(source, { confirmText, cancelText, title })`.
 *
 * @param {File | Blob | string | HTMLImageElement} source
 * @param {import('../types.d.ts').ModalOptions} [opts]
 * @returns {Promise<Blob | null>} Cropped blob or null if cancelled.
 */
export function openCropper(source, opts = {}) {
    return new Promise((resolve) => {
        const modal = new Modal(source, opts, resolve)
        document.body.appendChild(modal.element)
    })
}

/**
 * Modal wrapper for Cropper.
 * Creates: overlay → dialog → title → viewport (Cropper) → toolbar → buttons.
 */
class Modal {
    /** @type {HTMLElement} */ #overlay
    /** @type {Cropper | null} */ #cropper = null
    /** @type {Toolbar | null} */ #toolbar = null
    /** @type {(result: Blob | null) => void} */ #resolve
    /** @type {(e: KeyboardEvent) => void} */ #onKeyDown
    /** @type {boolean} */ #done = false

    /**
     * @param {File | Blob | string | HTMLImageElement} source
     * @param {import('../types.d.ts').ModalOptions} opts
     * @param {(result: Blob | null) => void} resolve
     */
    constructor(source, opts, resolve) {
        this.#resolve = resolve

        const limits = { ...DEFAULT_LIMITS, ...opts.limits }

        // Overlay
        this.#overlay = document.createElement('div')
        this.#overlay.className = 'oe-cropper-overlay'
        if (opts.theme === 'light') {
            this.#overlay.classList.add('oe-theme-light')
        }

        // Dialog
        const dialog = document.createElement('div')
        dialog.className = 'oe-cropper-dialog'

        // Title
        const titleText = opts.title ?? opts.locale?.title ?? 'Crop image'
        if (titleText) {
            const titleEl = document.createElement('div')
            titleEl.className = 'oe-cropper-title'
            titleEl.textContent = titleText
            dialog.appendChild(titleEl)
        }

        // Cropper container
        const container = document.createElement('div')
        container.className = 'oe-cropper-container'
        dialog.appendChild(container)

        // Create the cropper
        this.#cropper = new Cropper({
            ...opts,
            source,
            container,
            toolbar: false, // We manage toolbar separately
        })

        // Toolbar
        const showToolbar = opts.toolbar !== false
        if (showToolbar) {
            this.#toolbar = new Toolbar({ limits, locale: opts.locale })
            this.#toolbar.onAction = (action, value) => this.#handleToolbarAction(action, value)
            dialog.appendChild(this.#toolbar.element)

            // Sync toolbar slider with initial scale and on transform changes
            this.#cropper.once('ready', () => {
                this.#toolbar?.updateScale(this.#cropper?.getTransform().scale ?? 1)
            })
            this.#cropper.on('change', ({ transform }) => {
                this.#toolbar?.updateScale(transform.scale)
            })
        }

        // Buttons
        const btns = document.createElement('div')
        btns.className = 'oe-cropper-btns'

        const cancelBtn = document.createElement('button')
        cancelBtn.type = 'button'
        cancelBtn.className = 'oe-cropper-btn oe-cropper-btn--cancel'
        cancelBtn.textContent = opts.cancelText ?? opts.locale?.cancel ?? 'Cancel'
        cancelBtn.addEventListener('click', () => this.#finish(null))

        const confirmBtn = document.createElement('button')
        confirmBtn.type = 'button'
        confirmBtn.className = 'oe-cropper-btn oe-cropper-btn--confirm'
        confirmBtn.textContent = opts.confirmText ?? opts.locale?.confirm ?? 'Apply'
        confirmBtn.addEventListener('click', () => this.#handleConfirm())

        btns.appendChild(cancelBtn)
        btns.appendChild(confirmBtn)
        dialog.appendChild(btns)

        this.#overlay.appendChild(dialog)

        // Click outside to cancel
        this.#overlay.addEventListener('click', (e) => {
            if (e.target === this.#overlay) this.#finish(null)
        })

        // Escape to cancel
        this.#onKeyDown = (e) => {
            if (e.key === 'Escape') this.#finish(null)
        }
        document.addEventListener('keydown', this.#onKeyDown)
    }

    /** The modal overlay element. */
    get element() { return this.#overlay }

    async #handleConfirm() {
        if (!this.#cropper) return
        try {
            const blob = await this.#cropper.crop()
            this.#finish(blob)
        } catch {
            this.#finish(null)
        }
    }

    /**
     * @param {string} action
     * @param {number} [value]
     */
    #handleToolbarAction(action, value) {
        if (!this.#cropper) return

        const t = this.#cropper.getTransform()
        const step = 0.1
        const rotateStep = 15

        // Zoom pivot: viewport center
        const el = this.#cropper.element
        const cx = el ? el.offsetWidth / 2 : 0
        const cy = el ? el.offsetHeight / 2 : 0

        switch (action) {
            case 'zoomIn': {
                const ns = t.scale + step
                const r = ns / t.scale
                this.#cropper.setTransform({ scale: ns, x: cx - (cx - t.x) * r, y: cy - (cy - t.y) * r })
                break
            }
            case 'zoomOut': {
                const ns = t.scale - step
                const r = ns / t.scale
                this.#cropper.setTransform({ scale: ns, x: cx - (cx - t.x) * r, y: cy - (cy - t.y) * r })
                break
            }
            case 'zoom': {
                if (value === undefined) break
                const r = value / t.scale
                this.#cropper.setTransform({ scale: value, x: cx - (cx - t.x) * r, y: cy - (cy - t.y) * r })
                break
            }
            case 'rotateLeft':
                this.#cropper.setTransform({ rotation: t.rotation - rotateStep })
                break
            case 'rotateRight':
                this.#cropper.setTransform({ rotation: t.rotation + rotateStep })
                break
            case 'reset':
                this.#cropper.reset()
                break
        }
    }

    /** @param {Blob | null} result */
    #finish(result) {
        if (this.#done) return
        this.#done = true
        document.removeEventListener('keydown', this.#onKeyDown)
        this.#cropper?.destroy()
        this.#cropper = null
        this.#toolbar?.destroy()
        this.#toolbar = null
        this.#overlay.remove()
        this.#resolve(result)
    }
}
