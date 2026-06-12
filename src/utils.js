/**
 * Clamp a value between min and max.
 *
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max)
}

/**
 * Convert degrees to radians.
 *
 * @param {number} deg
 * @returns {number}
 */
export function degToRad(deg) {
    return (deg * Math.PI) / 180
}

/**
 * Convert radians to degrees.
 *
 * @param {number} rad
 * @returns {number}
 */
export function radToDeg(rad) {
    return (rad * 180) / Math.PI
}

/**
 * Load an image from a File, Blob, or URL string.
 *
 * @param {File | Blob | string | HTMLImageElement} source
 * @returns {Promise<{ image: HTMLImageElement, cleanup: () => void }>}
 */
export function loadImage(source) {
    if (source instanceof HTMLImageElement) {
        if (source.complete && source.naturalWidth > 0) {
            return Promise.resolve({ image: source, cleanup() {} })
        }
        return new Promise((resolve, reject) => {
            const onLoad = () => { unbind(); resolve({ image: source, cleanup() {} }) }
            const onError = () => { unbind(); reject(new Error('Failed to load image')) }
            const unbind = () => {
                source.removeEventListener('load', onLoad)
                source.removeEventListener('error', onError)
            }
            source.addEventListener('load', onLoad)
            source.addEventListener('error', onError)
        })
    }

    return new Promise((resolve, reject) => {
        const img = new Image()
        const isBlob = source instanceof Blob
        const url = isBlob ? URL.createObjectURL(source) : /** @type {string} */ (source)
        const cleanup = () => { if (isBlob) URL.revokeObjectURL(url) }

        img.onload = () => resolve({ image: img, cleanup })
        img.onerror = () => { cleanup(); reject(new Error('Failed to load image')) }

        if (!isBlob && !url.startsWith('data:')) {
            img.crossOrigin = 'anonymous'
        }
        img.src = url
    })
}

/**
 * Calculate the fit-scale so the image is fully contained in the viewport.
 *
 * @param {{ width: number, height: number }} imageSize
 * @param {{ width: number, height: number }} viewportSize
 * @returns {number}
 */
export function calcFitScale(imageSize, viewportSize) {
    return Math.min(viewportSize.width / imageSize.width, viewportSize.height / imageSize.height)
}
