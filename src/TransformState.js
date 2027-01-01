import { clamp } from './utils.js'

/** Clamp before zooming so the pointer stays over the same image pixel at the limits. */
export function zoomAt(transform, scale, limits, x, y) {
    return TransformState.from(transform)
        .withZoom(clamp(scale, limits.minScale, limits.maxScale), x, y)
        .toPlain()
}

/**
 * Immutable value object representing the image transform.
 * Every mutation method returns a new instance.
 */
export class TransformState {
    /** @type {number} */ #x
    /** @type {number} */ #y
    /** @type {number} */ #scale
    /** @type {number} */ #rotation

    /**
     * @param {number} [x=0]
     * @param {number} [y=0]
     * @param {number} [scale=1]
     * @param {number} [rotation=0]
     */
    constructor(x = 0, y = 0, scale = 1, rotation = 0) {
        if (![x, y, scale, rotation].every(Number.isFinite)) {
            throw new TypeError('Transform values must be finite numbers')
        }
        if (scale <= 0) throw new RangeError('Transform scale must be greater than zero')
        this.#x = x
        this.#y = y
        this.#scale = scale
        this.#rotation = rotation
    }

    get x() { return this.#x }
    get y() { return this.#y }
    get scale() { return this.#scale }
    get rotation() { return this.#rotation }

    /**
     * Return a new state with an added pan offset.
     *
     * @param {number} dx
     * @param {number} dy
     * @returns {TransformState}
     */
    withPan(dx, dy) {
        return new TransformState(this.#x + dx, this.#y + dy, this.#scale, this.#rotation)
    }

    /**
     * Return a new state zoomed around a pivot point.
     * The point under (pivotX, pivotY) stays fixed on screen.
     *
     * @param {number} newScale
     * @param {number} pivotX  Pivot X in viewport coordinates
     * @param {number} pivotY  Pivot Y in viewport coordinates
     * @returns {TransformState}
     */
    withZoom(newScale, pivotX, pivotY) {
        const ratio = newScale / this.#scale
        const nx = pivotX - (pivotX - this.#x) * ratio
        const ny = pivotY - (pivotY - this.#y) * ratio
        return new TransformState(nx, ny, newScale, this.#rotation)
    }

    /**
     * Return a new state with added rotation (in degrees).
     *
     * @param {number} deltaDeg
     * @returns {TransformState}
     */
    withRotation(deltaDeg) {
        return new TransformState(this.#x, this.#y, this.#scale, this.#rotation + deltaDeg)
    }

    /**
     * Return a new state with scale clamped to limits.
     *
     * @param {import('./types.d.ts').TransformLimits} limits
     * @returns {TransformState}
     */
    clamp(limits) {
        const s = clamp(this.#scale, limits.minScale, limits.maxScale)
        const r = limits.allowRotation ? this.#rotation : 0
        if (s === this.#scale && r === this.#rotation) return this
        return new TransformState(this.#x, this.#y, s, r)
    }

    /**
     * @param {TransformState} other
     * @returns {boolean}
     */
    equals(other) {
        // Independent package copies and iframe modules have distinct
        // private brands. Retain stored-value equality for our own brand,
        // and compare the public coordinates of compatible foreign states.
        if (#x in other) {
            return this.#x === other.#x
                && this.#y === other.#y
                && this.#scale === other.#scale
                && this.#rotation === other.#rotation
        }
        return this.#x === other.x
            && this.#y === other.y
            && this.#scale === other.scale
            && this.#rotation === other.rotation
    }

    /**
     * @returns {import('./types.d.ts').Transform}
     */
    toPlain() {
        return { x: this.#x, y: this.#y, scale: this.#scale, rotation: this.#rotation }
    }

    /**
     * Create from a plain object.
     *
     * @param {Partial<import('./types.d.ts').Transform>} [obj]
     * @returns {TransformState}
     */
    static from(obj) {
        if (!obj) return new TransformState()
        return new TransformState(obj.x ?? 0, obj.y ?? 0, obj.scale ?? 1, obj.rotation ?? 0)
    }
}
