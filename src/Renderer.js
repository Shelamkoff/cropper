import { degToRad } from './utils.js'

const SUPPORTED_FORMATS = new Set(['image/webp', 'image/png', 'image/jpeg'])
const MAX_DIMENSION = 16_384
const MAX_PIXELS = 67_108_864

/** Canvas silently ignores unsupported colors. Check against two distinct defaults. */
export function setFillColor(ctx, color) {
    ctx.fillStyle = '#000000'
    ctx.fillStyle = color
    if (ctx.fillStyle !== '#000000') return
    ctx.fillStyle = '#ffffff'
    ctx.fillStyle = color
    if (ctx.fillStyle === '#ffffff') throw new TypeError('output fillColor must be a valid canvas color')
}

/**
 * Canvas-based crop renderer.
 * Produces the final cropped Blob by drawing the image
 * through the current transform and clip region.
 */
export class Renderer {
    /**
     * Render the cropped image as a Blob.
     *
     * @param {{
     *   image: HTMLImageElement,
     *   transform: import('./TransformState.js').TransformState,
     *   clipRegion: import('./types.d.ts').ClipRegion,
     *   fitScale: number,
     *   outputConfig: import('./types.d.ts').OutputConfig,
     * }} params
     * @returns {Promise<Blob>}
     */
    async render({ image, transform, clipRegion, fitScale, outputConfig, ownerDocument = image.ownerDocument }) {
        const outW = outputConfig.width
        const outH = outputConfig.height ?? outW
        const format = outputConfig.format ?? 'image/webp'
        const quality = outputConfig.quality ?? 0.85
        const fillColor = outputConfig.fillColor ?? '#000'

        if (![outW, outH].every((value) => Number.isInteger(value) && value > 0)) {
            throw new RangeError('Output width and height must be positive integers')
        }
        if (outW > MAX_DIMENSION || outH > MAX_DIMENSION || outW * outH > MAX_PIXELS) {
            throw new RangeError(`Output exceeds the ${MAX_DIMENSION}px / ${MAX_PIXELS} pixel safety limit`)
        }
        if (!SUPPORTED_FORMATS.has(format)) {
            throw new TypeError('Unsupported output format')
        }
        if (!Number.isFinite(quality) || quality < 0 || quality > 1) {
            throw new RangeError('Output quality must be between 0 and 1')
        }
        if (typeof fillColor !== 'string' || fillColor.trim() === '') {
            throw new TypeError('Output fillColor must be a non-empty string')
        }
        if (!Number.isFinite(fitScale) || fitScale <= 0) {
            throw new RangeError('fitScale must be a positive finite number')
        }
        // Validate the same geometry that this invocation will draw. Structural
        // accessors can change between reads, even within a synchronous render.
        const { naturalWidth, naturalHeight } = image
        if (![naturalWidth, naturalHeight].every((value) => Number.isFinite(value) && value > 0)) {
            throw new RangeError('Image dimensions must be positive finite numbers')
        }
        const { type } = clipRegion
        if (!['circle', 'rect'].includes(type)) throw new TypeError('Invalid clip region')
        const { cx, cy, rx, ry } = clipRegion
        if (![cx, cy, rx, ry].every(Number.isFinite) || rx <= 0 || ry <= 0) {
            throw new TypeError('Invalid clip region')
        }
        const { x: sourceX, y: sourceY, scale, rotation } = transform
        if (![sourceX, sourceY, scale, rotation].every(Number.isFinite) || scale <= 0) {
            throw new TypeError('Invalid transform')
        }

        const canvas = ownerDocument.createElement('canvas')
        canvas.width = outW
        canvas.height = outH
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('Canvas 2D context not available')

        // Background fill
        setFillColor(ctx, fillColor)
        ctx.fillRect(0, 0, outW, outH)

        ctx.save()
        try {
            // Align the centre of the output with the centre of the preview.
            ctx.translate(outW / 2, outH / 2)
            if (type === 'circle') {
                const outputRadius = Math.min(outW, outH) / 2
                ctx.beginPath()
                ctx.arc(0, 0, outputRadius, 0, Math.PI * 2)
                ctx.clip()
                const outputScale = outputRadius / Math.min(rx, ry)
                ctx.scale(outputScale, outputScale)
            } else {
                ctx.scale(outW / (rx * 2), outH / (ry * 2))
            }

            // Apply the viewport-to-output scale after rotating in viewport space.
            const imgW = naturalWidth * fitScale * scale
            const imgH = naturalHeight * fitScale * scale
            const x = sourceX - cx
            const y = sourceY - cy
            if (rotation !== 0) {
                // Rotate around image top-left to match CSS transform-origin: 0 0
                ctx.translate(x, y)
                ctx.rotate(degToRad(rotation))
                ctx.drawImage(image, 0, 0, imgW, imgH)
            } else {
                ctx.drawImage(image, x, y, imgW, imgH)
            }
        } finally {
            ctx.restore()
        }

        // Each encoder needs its own promise boundary. A synchronous error
        // from the fallback may occur long after the first callback was queued.
        const blob = await new Promise(resolve => canvas.toBlob(resolve, format, quality))
        if (blob) return blob
        const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
        if (!png) throw new Error('Failed to create image blob')
        return png
    }
}
