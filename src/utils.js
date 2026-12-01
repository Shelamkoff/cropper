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
 * Load an image from a File, Blob, URL string, or existing image element.
 *
 * @param {File | Blob | string | HTMLImageElement} source
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ image: HTMLImageElement, cleanup: () => void }>}
 */
export function loadImage(source, signal) {
    if (signal?.aborted) {
        return Promise.reject(new DOMException('Image loading aborted', 'AbortError'))
    }

    if (source instanceof HTMLImageElement) {
        if (source.complete) {
            if (source.naturalWidth > 0) {
                return Promise.resolve({ image: source, cleanup() {} })
            }
            // An empty element can still receive a source later. A completed
            // request with a selected URL has already delivered its error.
            if (source.currentSrc) return Promise.reject(new Error('Failed to load image'))
        }
        return new Promise((resolve, reject) => {
            let settled = false
            const onLoad = () => {
                if (settled) return
                settled = true
                unbind()
                resolve({ image: source, cleanup() {} })
            }
            const onError = () => {
                if (settled) return
                settled = true
                unbind()
                reject(new Error('Failed to load image'))
            }
            const onAbort = () => {
                if (settled) return
                settled = true
                unbind()
                reject(new DOMException('Image loading aborted', 'AbortError'))
            }
            const unbind = () => {
                source.removeEventListener('load', onLoad)
                source.removeEventListener('error', onError)
                signal?.removeEventListener('abort', onAbort)
            }
            source.addEventListener('load', onLoad)
            source.addEventListener('error', onError)
            signal?.addEventListener('abort', onAbort, { once: true })
        })
    }

    return new Promise((resolve, reject) => {
        const img = new Image()
        const isBlob = source instanceof Blob
        const url = isBlob ? URL.createObjectURL(source) : /** @type {string} */ (source)
        let settled = false
        let cleaned = false
        const cleanup = () => {
            if (cleaned) return
            cleaned = true
            if (isBlob) URL.revokeObjectURL(url)
        }
        const unbind = () => {
            img.onload = null
            img.onerror = null
            signal?.removeEventListener('abort', onAbort)
        }
        const onAbort = () => {
            if (settled) return
            settled = true
            unbind()
            img.src = ''
            cleanup()
            reject(new DOMException('Image loading aborted', 'AbortError'))
        }

        img.onload = () => {
            if (settled) return
            settled = true
            unbind()
            resolve({ image: img, cleanup })
        }
        img.onerror = () => {
            if (settled) return
            settled = true
            unbind()
            cleanup()
            reject(new Error('Failed to load image'))
        }

        if (!isBlob && !url.startsWith('data:')) {
            img.crossOrigin = 'anonymous'
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        img.src = url
        // Cached data/blob URLs may become complete synchronously without a
        // later load task under virtual-time/headless scheduling.
        if (img.complete) {
            queueMicrotask(() => {
                if (img.naturalWidth > 0) img.onload?.(new Event('load'))
                else img.onerror?.(new Event('error'))
            })
        }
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
    const dimensions = [imageSize.width, imageSize.height, viewportSize.width, viewportSize.height]
    if (dimensions.some((value) => !Number.isFinite(value) || value <= 0)) {
        throw new RangeError('Image and viewport dimensions must be positive finite numbers')
    }
    return Math.min(viewportSize.width / imageSize.width, viewportSize.height / imageSize.height)
}

/**
 * Remap a viewport-space transform when the fitted coordinate system changes.
 * The image point under the viewport centre remains visually anchored.
 *
 * @param {import('./types.d.ts').Transform} transform
 * @param {{ width: number, height: number }} previousSize
 * @param {{ width: number, height: number }} nextSize
 * @param {number} fitRatio
 * @returns {import('./types.d.ts').Transform}
 */
export function remapTransformForViewportResize(transform, previousSize, nextSize, fitRatio) {
    if (!Number.isFinite(fitRatio) || fitRatio <= 0) {
        throw new RangeError('fitRatio must be a positive finite number')
    }
    return {
        ...transform,
        x: nextSize.width / 2 - (previousSize.width / 2 - transform.x) * fitRatio,
        y: nextSize.height / 2 - (previousSize.height / 2 - transform.y) * fitRatio,
    }
}
