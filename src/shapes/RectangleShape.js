/**
 * Rectangle crop shape with configurable aspect ratio.
 * Renders four semi-transparent overlay strips around the crop area.
 *
 * @implements {import('../types.d.ts').IShapeStrategy}
 */
export class RectangleShape {
    /** @type {number} */ #aspectRatio
    /** @type {HTMLElement | null} */ #mask = null

    /**
     * @param {number} [aspectRatio=1]  Width / height ratio
     */
    constructor(aspectRatio = 1) {
        if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) {
            throw new RangeError('aspectRatio must be a positive finite number')
        }
        this.#aspectRatio = aspectRatio
    }

    /**
     * @param {{ width: number, height: number }} viewportSize
     * @returns {HTMLElement}
     */
    renderMask(viewportSize, document = globalThis.document) {
        this.destroy()
        this.#mask = document.createElement('div')
        this.#mask.className = 'oe-cropper-mask oe-cropper-mask--rect'
        this.update(viewportSize)
        return this.#mask
    }

    /**
     * @param {{ width: number, height: number }} viewportSize
     * @returns {import('../types.d.ts').ClipRegion}
     */
    getClipRegion(viewportSize) {
        const { w, h } = this.#calcCropSize(viewportSize)
        return {
            type: 'rect',
            cx: viewportSize.width / 2,
            cy: viewportSize.height / 2,
            rx: w / 2,
            ry: h / 2,
        }
    }

    /**
     * @param {{ width: number, height: number }} viewportSize
     */
    update(viewportSize) {
        if (!this.#mask) return
        const { w, h } = this.#calcCropSize(viewportSize)
        const left = (viewportSize.width - w) / 2
        const top = (viewportSize.height - h) / 2
        this.#mask.style.setProperty('--crop-left', left + 'px')
        this.#mask.style.setProperty('--crop-top', top + 'px')
        this.#mask.style.setProperty('--crop-width', w + 'px')
        this.#mask.style.setProperty('--crop-height', h + 'px')
    }

    destroy() {
        this.#mask?.remove()
        this.#mask = null
    }

    /**
     * Calculate the largest rectangle with the given aspect ratio that fits the viewport.
     *
     * @param {{ width: number, height: number }} viewportSize
     * @returns {{ w: number, h: number }}
     */
    #calcCropSize(viewportSize) {
        const vpRatio = viewportSize.width / viewportSize.height
        let w, h
        if (this.#aspectRatio > vpRatio) {
            w = viewportSize.width
            h = w / this.#aspectRatio
        } else {
            h = viewportSize.height
            w = h * this.#aspectRatio
        }
        return { w, h }
    }
}
