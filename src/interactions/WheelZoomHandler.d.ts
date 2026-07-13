import type { IInteractionHandler, InteractionContext } from '../types.js'

export class WheelZoomHandler implements IInteractionHandler {
    constructor(opts?: { zoomFactor?: number })
    enabled: boolean
    attach(ctx: InteractionContext): void
    detach(): void
}
