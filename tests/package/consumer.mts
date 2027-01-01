import '@shelamkoff/cropper/styles.css'
import {
  Cropper, CropperDialog, Renderer, Toolbar, TransformState, cropperStylesUrl,
  type ClipRegion, type CropperOptions, type CropperDialogState, type IInteractionHandler, type Transform,
} from '@shelamkoff/cropper'

const source = new Image()
const options: CropperOptions = {
  source,
  ownerDocument: document,
  container: document.createElement('div'),
  shape: { type: 'rectangle', aspectRatio: 16 / 9 },
  locale: { viewportLabel: 'Crop image preview' },
  output: { width: 640, height: 360, format: 'image/png' },
}
const cropper = new Cropper(options)
cropper.once('ready', ({ imageSize }) => {
  const width: number = imageSize.width
  cropper.setTransform({ x: width / 2 })
})
cropper.on('crop', ({ blob, transform }) => {
  const result: [Blob, Transform] = [blob, transform]
  return result
})
await cropper.crop() satisfies Blob

const dialog = new CropperDialog(source, { ownerDocument: document }).open()
dialog.state satisfies CropperDialogState
await dialog.result satisfies Blob | null
cropperStylesUrl satisfies string

// Partial configuration permits explicit undefined with ordinary strict TypeScript.
const optionalDefaults: CropperOptions = {
  source,
  output: { width: undefined, fillColor: undefined },
  limits: { minScale: undefined, maxScale: undefined, allowRotation: undefined },
  initialTransform: { x: undefined, y: undefined, scale: undefined, rotation: undefined },
}
new Cropper(optionalDefaults).destroy()
new CropperDialog(source, optionalDefaults).destroy()

// Event listeners are invoked without a receiver. Bind a method that needs its owner.
const observer = {
  calls: 0,
  changed(this: { calls: number }, { transform }: { transform: Transform }) {
    this.calls += transform.scale
  },
}
// @ts-expect-error a detached on() listener cannot depend on the observer receiver
cropper.on('change', observer.changed)
// @ts-expect-error once() uses the same detached invocation contract
cropper.once('change', observer.changed)
const bound = observer.changed.bind(observer)
cropper.on('change', bound)
cropper.once('change', bound)
cropper.off('change', observer.changed) // removal only compares identity
cropper.on('change', function ({ transform }) {
  const receiver: undefined = this
  transform.scale satisfies number
  void receiver
})

// A Toolbar action receives its Toolbar as the receiver, not an arbitrary owner.
const toolbar = new Toolbar({ limits: { minScale: 0.5, maxScale: 2, allowRotation: false } })
const toolbarObserver = {
  actions: [] as string[],
  action(this: { actions: string[] }, action: string) { this.actions.push(action) },
}
// @ts-expect-error a method requiring a different owner must be bound
toolbar.onAction = toolbarObserver.action
toolbar.onAction = toolbarObserver.action.bind(toolbarObserver)
toolbar.onAction = function (action, value) {
  const receiver: Toolbar = this
  action satisfies string
  value satisfies number | undefined
  receiver.updateScale(1)
}
toolbar.onAction = function (this: Toolbar, action) {
  action satisfies string
  this.updateScale(1)
}
const previousAction = toolbar.onAction
// @ts-expect-error an extracted receiver-dependent callback needs its toolbar
previousAction('reset')
previousAction.call(toolbar, 'reset')
toolbar.onAction = action => { action satisfies string }
toolbar.onAction = previousAction
toolbar.onAction = function (this: void, action) { action satisfies string }
toolbar.onAction = null


// Compatible independently implemented values retain the structural state contract.
const ownState = new TransformState(2, -3, 1.5, 45)
const compatibleState = {
  ...ownState.toPlain(),
  withPan: ownState.withPan.bind(ownState),
  withZoom: ownState.withZoom.bind(ownState),
  withRotation: ownState.withRotation.bind(ownState),
  clamp: ownState.clamp.bind(ownState),
  equals: ownState.equals.bind(ownState),
  toPlain: ownState.toPlain.bind(ownState),
} satisfies TransformState
ownState.equals(compatibleState) satisfies boolean


// Renderer accepts the public structural geometry interfaces, including getters.
const accessorState = { ...compatibleState, get x() { return 12 } } satisfies TransformState
const accessorClip = {
  get type() { return 'rect' as const },
  get cx() { return 32 },
  get cy() { return 24 },
  get rx() { return 32 },
  get ry() { return 24 },
} satisfies ClipRegion
await new Renderer().render({
  image: source, transform: accessorState, clipRegion: accessorClip,
  fitScale: 1, outputConfig: { width: 64, height: 48, format: 'image/png' },
}) satisfies Blob


// Cropper-owned interaction readers return ordinary, locally mutable values.
const snapshotReader: IInteractionHandler = {
  enabled: true,
  attach(context) {
    const size = context.viewportSize
    const limits = context.limits
    size.width /= 2
    limits.maxScale = 1.5
    context.setTransform({ ...context.getTransform(), x: size.width, scale: limits.maxScale })
  },
  detach() {},
}
new Cropper({ source, customInteractions: [snapshotReader] }).destroy()
