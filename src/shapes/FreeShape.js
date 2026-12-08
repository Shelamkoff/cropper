/**
 * Free shape — no mask, the entire viewport is the crop area.
 *
 * @implements {import('../types.d.ts').IShapeStrategy}
 */
export class FreeShape {
    /** @type {HTMLElement | null} */ #mask = null

    /**
     * @param {{ width: number, height: number }} _viewportSize
     * @returns {HTMLElement}
     */
    renderMask(_viewportSize, document = globalThis.document) {
        this.destroy()
        this.#mask = document.createElement('div')
        this.#mask.className = 'oe-cropper-mask oe-cropper-mask--free'
        return this.#mask
    }

    /**
     * @param {{ width: number, height: number }} viewportSize
     * @returns {import('../types.d.ts').ClipRegion}
     */
    getClipRegion(viewportSize) {
        return {
            type: 'rect',
            cx: viewportSize.width / 2,
            cy: viewportSize.height / 2,
            rx: viewportSize.width / 2,
            ry: viewportSize.height / 2,
        }
    }

    /**
     * @param {{ width: number, height: number }} _viewportSize
     */
    update(_viewportSize) {}

    destroy() {
        this.#mask?.remove()
        this.#mask = null
    }
}
