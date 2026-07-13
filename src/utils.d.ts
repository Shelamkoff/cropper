import type { Size, Transform } from './types.js'

export function clamp(value: number, min: number, max: number): number
export function degToRad(deg: number): number
export function radToDeg(rad: number): number
export function loadImage(
    source: File | Blob | string | HTMLImageElement,
    signal?: AbortSignal,
): Promise<{ image: HTMLImageElement; cleanup: () => void }>
export function calcFitScale(imageSize: Size, viewportSize: Size): number
export function remapTransformForViewportResize(
    transform: Transform,
    previousSize: Size,
    nextSize: Size,
    fitRatio: number,
): Transform
