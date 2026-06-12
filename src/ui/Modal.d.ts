import type { ModalOptions } from '../types.d.ts'

/**
 * Open a cropper in a modal dialog.
 * Returns the cropped blob, or null if cancelled.
 */
export function openCropper(
    source: File | Blob | string | HTMLImageElement,
    opts?: ModalOptions,
): Promise<Blob | null>
