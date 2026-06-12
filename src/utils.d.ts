import type { Size } from './types.d.ts'

export function clamp(value: number, min: number, max: number): number
export function degToRad(deg: number): number
export function radToDeg(rad: number): number
export function loadImage(
    source: File | Blob | string | HTMLImageElement,
): Promise<{ image: HTMLImageElement; cleanup: () => void }>
export function calcFitScale(imageSize: Size, viewportSize: Size): number
