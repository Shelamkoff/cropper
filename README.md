# @shelamkoff/cropper

Framework-agnostic image cropper with immutable transforms, interchangeable crop shapes, input handlers, canvas output, and an owned modal controller.

## Install

```bash
npm install @shelamkoff/cropper @shelamkoff/event-bus
```

```js
import { CropperDialog } from '@shelamkoff/cropper'
import '@shelamkoff/cropper/styles.css'

const dialog = new CropperDialog(file, {
  shape: { type: 'circle' },
  output: { width: 512, format: 'image/webp', quality: 0.85 },
})

dialog.open()
const blob = await dialog.result // Blob or null after cancel/destroy
dialog.destroy()
```

The lower-level `Cropper` class accepts `source`, optional `container`, `viewportSize`, `limits`, `initialTransform`, built-in `interactions`, and custom shape/interaction strategies. Subscribe to `ready`, `change`, `crop`, `error`, and `destroy` with `on()`.

```js
const cropper = new Cropper({ source: file, container })
await new Promise((resolve, reject) => {
  if (cropper.ready) return resolve()
  cropper.once('ready', resolve)
  cropper.once('error', ({ error }) => reject(error))
})
cropper.setTransform({ scale: 1.5 })
const blob = await cropper.crop()
cropper.destroy()
```

Calling `crop()` before the `ready` event rejects with `Image not loaded`. Supported sources are a non-empty URL/data URL string, `Blob`/`File`, or `HTMLImageElement`. Built-in shapes are `circle`, `rectangle`, and `free`; built-in interactions are `drag`, `wheel`, `pinch`, and `keyboard`.

`cropperStylesUrl` exposes the packaged stylesheet for hosts that inject styles dynamically. Construction validates positive viewport/output dimensions, transform limits, quality, format, fill color, and strategy/interaction contracts. Rendering additionally enforces a maximum side of `16384px` and `67,108,864` output pixels before allocating a canvas. Object URLs, image loads, handlers, focus ownership, and modal DOM are released by `destroy()`.

The current package version is `1.0.0`. It is ESM, depends on `@shelamkoff/event-bus`, and is released under the MIT License.
