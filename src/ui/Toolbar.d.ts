import type { TransformLimits, CropperLocale } from '../types.d.ts'

export class Toolbar {
    constructor(params: {
        limits: TransformLimits
        locale?: Partial<CropperLocale>
    })

    readonly element: HTMLElement

    onAction: ((action: string, value?: number) => void) | null

    updateScale(scale: number): void
    destroy(): void
}
