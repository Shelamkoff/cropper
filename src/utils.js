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

/** Validate native brands rather than relying on the importing window's constructors. */
export function isBlob(value) {
    try {
        Object.getOwnPropertyDescriptor(Blob.prototype, 'size').get.call(value)
        return true
    } catch { return false }
}

export function isImageElement(value) {
    try {
        Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'naturalWidth').get.call(value)
        return true
    } catch { return false }
}

export function isHTMLElement(value) {
    try {
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'title').get.call(value)
        return true
    } catch { return false }
}

/** Resolve one live DOM realm for the complete lifetime of an instance. */
export function resolveOwnerDocument(explicit, container, source) {
    const doc = explicit ?? container?.ownerDocument
        ?? (isImageElement(source) ? source.ownerDocument : globalThis.document)
    if (!doc?.defaultView || doc.defaultView.document !== doc) {
        throw new TypeError('Cropper requires an ownerDocument with an active window')
    }
    if (container !== undefined && (!isHTMLElement(container) || container.ownerDocument !== doc)) {
        throw new TypeError('Cropper container must be an HTMLElement in ownerDocument')
    }
    return doc
}

/** Capture the decoded borrowed blob image, even after its URL is revoked. */
async function snapshotBlobImage(element, signal, ownerDocument) {
    const view = ownerDocument.defaultView
    const canvas = ownerDocument.createElement('canvas')
    canvas.width = element.naturalWidth
    canvas.height = element.naturalHeight
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas 2D context not available')
    // Capture a synchronous fallback before the caller can reuse the image.
    context.drawImage(element, 0, 0, canvas.width, canvas.height)

    // Natural dimensions of a responsive image are density-corrected. An
    // ImageBitmap retains the selected resource's actual decoded pixels.
    const responsive = element.srcset || element.parentElement?.localName === 'picture'
    let physicalCanvas
    if (responsive && typeof view.createImageBitmap === 'function') {
        let bitmap
        try { bitmap = await view.createImageBitmap(element) }
        catch { /* retain the synchronous canvas for unsupported bitmap sources */ }
        if (bitmap) {
            try {
                if (signal?.aborted) throw new view.DOMException('Image loading aborted', 'AbortError')
                if (bitmap.width !== canvas.width || bitmap.height !== canvas.height) {
                    const candidate = ownerDocument.createElement('canvas')
                    candidate.width = bitmap.width
                    candidate.height = bitmap.height
                    const candidateContext = candidate.getContext('2d')
                    if (candidateContext) {
                        candidateContext.drawImage(bitmap, 0, 0)
                        physicalCanvas = candidate
                    }
                }
            } catch (error) {
                if (signal?.aborted) throw error
                // A native canvas can reject the physical dimensions. Keep
                // the former density-corrected snapshot in that case.
            } finally { bitmap.close() }
        }
    }
    const encode = candidate => {
        if (signal?.aborted) return Promise.reject(new view.DOMException('Image loading aborted', 'AbortError'))
        return new Promise((resolve, reject) => {
            candidate.toBlob(blob => {
                if (blob) resolve(blob)
                else reject(new Error('Failed to copy decoded image'))
            })
        })
    }
    if (physicalCanvas) {
        try { return await encode(physicalCanvas) }
        catch (error) {
            if (signal?.aborted) throw error
            // Preserve the original fallback if full-resolution encoding
            // is not available in this browser.
        }
    }
    return encode(canvas)
}

/**
 * Load an image from a File, Blob, URL string, or existing image element.
 *
 * @param {File | Blob | string | HTMLImageElement} source
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ image: HTMLImageElement, cleanup: () => void }>}
 */
export function loadImage(source, signal, ownerDocument = resolveOwnerDocument(undefined, undefined, source)) {
    const view = ownerDocument.defaultView
    if (signal?.aborted) {
        return Promise.reject(new view.DOMException('Image loading aborted', 'AbortError'))
    }

    const element = isImageElement(source) ? source : null
    if (element && (!element.complete || !element.naturalWidth)) {
        // An empty element can still receive a source later. A completed
        // request with a selected URL has already delivered its error.
        if (element.complete && element.currentSrc) return Promise.reject(new Error('Failed to load image'))
        return new Promise((resolve, reject) => {
            let settled = false
            const onLoad = () => {
                if (settled) return
                settled = true
                unbind()
                resolve(loadImage(element, signal, ownerDocument))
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
                reject(new view.DOMException('Image loading aborted', 'AbortError'))
            }
            const unbind = () => {
                element.removeEventListener('load', onLoad)
                element.removeEventListener('error', onError)
                signal?.removeEventListener('abort', onAbort)
            }
            try {
                element.addEventListener('load', onLoad)
                if (!settled) element.addEventListener('error', onError)
                if (!settled) signal?.addEventListener('abort', onAbort, { once: true })
            } catch (error) {
                settled = true
                reject(error)
            }
            // Registration can partially succeed before throwing or dispatching.
            if (settled) unbind()
            else if (signal?.aborted) onAbort()
        })
    }

    // Decoded pixels can outlive a blob URL. Capture them before the caller
    // can reuse the element, then let the ordinary Blob path own its URL.
    if (element && (element.currentSrc || element.src).startsWith('blob:')) {
        return snapshotBlobImage(element, signal, ownerDocument)
            .then(blob => loadImage(blob, signal, ownerDocument))
    }

    return new Promise((resolve, reject) => {
        const img = ownerDocument.createElement('img')
        const ownsUrl = isBlob(source)
        const url = ownsUrl ? view.URL.createObjectURL(source)
            : element ? element.currentSrc || element.src : /** @type {string} */ (source)
        let settled = false
        let cleaned = false
        /** @type {number | undefined} */
        let pendingStart
        const cleanup = () => {
            if (cleaned) return
            cleaned = true
            if (ownsUrl) view.URL.revokeObjectURL(url)
        }
        const unbind = () => {
            if (pendingStart !== undefined) view.clearTimeout(pendingStart)
            img.onload = null
            img.onerror = null
            signal?.removeEventListener('abort', onAbort)
        }
        const onAbort = () => {
            if (settled) return
            settled = true
            unbind()
            if (ownsUrl && img.hasAttribute('src') && !img.complete) {
                // A local blob already submitted to WebKit must stay readable
                // until the image request settles. Neither event can commit it.
                img.onload = img.onerror = () => {
                    img.onload = img.onerror = null
                    cleanup()
                }
            } else {
                img.removeAttribute('src')
                cleanup()
            }
            reject(new view.DOMException('Image loading aborted', 'AbortError'))
        }

        img.onload = () => {
            if (settled) return
            settled = true
            unbind()
            resolve({ image: img, cleanup })
        }
        const fail = error => {
            if (settled) return
            settled = true
            reject(error)
            unbind()
            cleanup()
        }
        img.onerror = () => fail(new Error('Failed to load image'))

        if (element) {
            if (element.crossOrigin !== null) img.crossOrigin = element.crossOrigin
            if (element.referrerPolicy) img.referrerPolicy = element.referrerPolicy
        } else if (!ownsUrl && !url.startsWith('data:')) {
            img.crossOrigin = 'anonymous'
        }
        try { signal?.addEventListener('abort', onAbort, { once: true }) }
        catch (error) { fail(error); return }
        if (signal?.aborted) return onAbort()
        if (settled) return
        const start = () => {
            if (settled) return
            try { img.src = url } catch (error) {
                fail(error)
                return
            }
            // Cached data/blob URLs may become complete synchronously without a
            // later load task under virtual-time/headless scheduling.
            if (img.complete) {
                queueMicrotask(() => {
                    if (img.naturalWidth > 0) img.onload?.(new view.Event('load'))
                    else img.onerror?.(new view.Event('error'))
                })
            }
        }
        // A host may close several dialogs in one turn. Start local decoding
        // only after those cancellations have released their URLs.
        if (ownsUrl) {
            try { pendingStart = view.setTimeout(start, 0) }
            catch (error) { fail(error) }
        } else start()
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
