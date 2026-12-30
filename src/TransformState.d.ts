import type { Transform, TransformLimits } from './types.js'

export class TransformState {
    constructor(x?: number, y?: number, scale?: number, rotation?: number)

    readonly x: number
    readonly y: number
    readonly scale: number
    readonly rotation: number

    withPan(dx: number, dy: number): TransformState
    withZoom(newScale: number, pivotX: number, pivotY: number): TransformState
    withRotation(deltaDeg: number): TransformState
    clamp(limits: TransformLimits): TransformState
    /** Compare stored values, or public coordinates of a compatible state from another module realm. */
    equals(other: TransformState): boolean
    toPlain(): Transform

    static from(obj?: Partial<Transform>): TransformState
}
