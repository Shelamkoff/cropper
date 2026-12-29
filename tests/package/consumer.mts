import '@shelamkoff/cropper/styles.css'
import {
  Cropper, CropperDialog, cropperStylesUrl,
  type CropperOptions, type CropperDialogState, type Transform,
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
