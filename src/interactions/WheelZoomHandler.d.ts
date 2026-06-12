import type { IInteractionHandler, InteractionContext } from '../types.d.ts'

export class WheelZoomHandler implements IInteractionHandler {
    constructor(opts?: { zoomFactor?: number })
    enabled: boolean
    attach(ctx: InteractionContext): void
    detach(): void
}
