import type { IInteractionHandler, InteractionContext } from '../types.d.ts'

export class DragHandler implements IInteractionHandler {
    enabled: boolean
    attach(ctx: InteractionContext): void
    detach(): void
}
