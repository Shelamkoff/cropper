import type { IInteractionHandler, InteractionContext } from '../types.d.ts'

export class KeyboardHandler implements IInteractionHandler {
    constructor(opts?: { panStep?: number; zoomStep?: number; rotateStep?: number })
    enabled: boolean
    attach(ctx: InteractionContext): void
    detach(): void
}
