import type { IInteractionHandler, InteractionContext } from '../types.d.ts'

export class PinchZoomHandler implements IInteractionHandler {
    enabled: boolean
    attach(ctx: InteractionContext): void
    detach(): void
}
