import type { IInteractionHandler, InteractionContext } from '../types.js'

export class DragHandler implements IInteractionHandler {
    enabled: boolean
    attach(ctx: InteractionContext): void
    detach(): void
}
