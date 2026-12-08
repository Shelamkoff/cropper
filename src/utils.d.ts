import type { Size, Transform } from './types.js'

export function clamp(value: number, min: number, max: number): number
export function degToRad(deg: number): number
export function radToDeg(rad: number): number
export function loadImage(
    source: File | Blob | string | HTMLImageElement,
    signal?: AbortSignal,
    ownerDocument?: Document,
): Promise<{ image: HTMLImageElement; cleanup: () => void }>
export function calcFitScale(imageSize: Size, viewportSize: Size): number
export function remapTransformForViewportResize(
    transform: Transform,
    previousSize: Size,
    nextSize: Size,
    fitRatio: number,
): Transform

export function isBlob(value: unknown): value is Blob
export function isImageElement(value: unknown): value is HTMLImageElement
export function isHTMLElement(value: unknown): value is HTMLElement
export function resolveOwnerDocument(explicit?: Document, container?: HTMLElement, source?: unknown): Document
