import { degToRad } from './utils.js'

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
    render({ image, transform, clipRegion, fitScale, outputConfig }) {
        const outW = outputConfig.width
        const outH = outputConfig.height ?? outputConfig.width
        const format = outputConfig.format ?? 'image/webp'
        const quality = outputConfig.quality ?? 0.85
        const fillColor = outputConfig.fillColor ?? '#000'

        const canvas = document.createElement('canvas')
        canvas.width = outW
        canvas.height = outH
        const ctx = canvas.getContext('2d')
        if (!ctx) return Promise.reject(new Error('Canvas 2D context not available'))

        // Background fill
        ctx.fillStyle = fillColor
        ctx.fillRect(0, 0, outW, outH)

        // Scale factor from clip region to output
        const scaleX = outW / (clipRegion.rx * 2)
        const scaleY = outH / (clipRegion.ry * 2)

        // Apply clip path
        ctx.save()
        if (clipRegion.type === 'circle') {
            ctx.beginPath()
            ctx.arc(outW / 2, outH / 2, Math.min(outW, outH) / 2, 0, Math.PI * 2)
            ctx.clip()
        }

        // Map viewport coordinates to output coordinates:
        // Output origin corresponds to the top-left of the clip region
        const clipLeft = clipRegion.cx - clipRegion.rx
        const clipTop = clipRegion.cy - clipRegion.ry

        // Image position in viewport coords
        const imgW = image.naturalWidth * fitScale * transform.scale
        const imgH = image.naturalHeight * fitScale * transform.scale
        const imgX = transform.x
        const imgY = transform.y

        // Transform image position to output coords
        const outImgX = (imgX - clipLeft) * scaleX
        const outImgY = (imgY - clipTop) * scaleY
        const outImgW = imgW * scaleX
        const outImgH = imgH * scaleY

        if (transform.rotation !== 0) {
            // Rotate around image top-left to match CSS transform-origin: 0 0
            ctx.translate(outImgX, outImgY)
            ctx.rotate(degToRad(transform.rotation))
            ctx.drawImage(image, 0, 0, outImgW, outImgH)
        } else {
            ctx.drawImage(image, outImgX, outImgY, outImgW, outImgH)
        }

        ctx.restore()

        return new Promise((resolve, reject) => {
            canvas.toBlob(
                (blob) => {
                    if (blob) { resolve(blob); return }
                    // Fallback to PNG
                    canvas.toBlob(
                        (pngBlob) => {
                            if (pngBlob) resolve(pngBlob)
                            else reject(new Error('Failed to create image blob'))
                        },
                        'image/png',
                    )
                },
                format,
                quality,
            )
        })
    }
}
