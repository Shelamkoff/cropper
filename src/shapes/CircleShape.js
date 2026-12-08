/**
 * Circle crop shape — renders a radial-gradient mask and provides a circular clip region.
 *
 * @implements {import('../types.d.ts').IShapeStrategy}
 */
export class CircleShape {
    /** @type {HTMLElement | null} */ #mask = null

    /**
     * @param {{ width: number, height: number }} viewportSize
     * @returns {HTMLElement}
     */
    renderMask(viewportSize, document = globalThis.document) {
        this.destroy()
        this.#mask = document.createElement('div')
        this.#mask.className = 'oe-cropper-mask oe-cropper-mask--circle'
        this.update(viewportSize)
        return this.#mask
    }

    /**
     * @param {{ width: number, height: number }} viewportSize
     * @returns {import('../types.d.ts').ClipRegion}
     */
    getClipRegion(viewportSize) {
        const r = Math.min(viewportSize.width, viewportSize.height) / 2
        return {
            type: 'circle',
            cx: viewportSize.width / 2,
            cy: viewportSize.height / 2,
            rx: r,
            ry: r,
        }
    }

    /**
     * @param {{ width: number, height: number }} _viewportSize
     */
    update(_viewportSize) {
        // Mask is CSS-driven (radial-gradient), no JS update needed
    }

    destroy() {
        this.#mask?.remove()
        this.#mask = null
    }
}
