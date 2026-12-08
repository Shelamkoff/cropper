import type { TransformLimits, CropperLocale } from '../types.js'

export class Toolbar {
    constructor(params: {
        limits: TransformLimits
        locale?: Partial<CropperLocale>
        ownerDocument?: Document
    })

    readonly element: HTMLElement

    onAction: ((action: string, value?: number) => void) | null

    updateScale(scale: number): void
    setDisabled(disabled: boolean): void
    destroy(): void
}
