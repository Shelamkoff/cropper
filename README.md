# @shelamkoff/cropper

Framework-agnostic image cropper with an owned modal controller, immutable transform state, replaceable crop shapes and interactions, and canvas output. Version `1.0.0` is an ESM package for modern browsers.

[Русская версия](./README.ru.md)

## Installation

```bash
npm install @shelamkoff/cropper @shelamkoff/event-bus
```

Import the styles once:

```js
import '@shelamkoff/cropper/styles.css'
```

`@shelamkoff/event-bus` is a runtime dependency. `cropperStylesUrl` is exported for hosts that inject a stylesheet link dynamically.

## Modal quick start

`CropperDialog` owns its overlay, focus, buttons, cropper instance, and cleanup:

```js
import { CropperDialog } from '@shelamkoff/cropper'
import '@shelamkoff/cropper/styles.css'

const dialog = new CropperDialog(file, {
  shape: { type: 'circle' },
  output: {
    width: 512,
    format: 'image/webp',
    quality: 0.85,
  },
})

dialog.open()
const blob = await dialog.result

if (blob) uploadAvatar(blob)
dialog.destroy()
```

`result` settles exactly once. Confirmation resolves it with a `Blob`; cancellation, an aborted `signal`, or destruction resolves it with `null`.

## Embedded cropper

Use `Cropper` when the host owns the surrounding UI:

```js
import { Cropper } from '@shelamkoff/cropper'

const cropper = new Cropper({
  source: file,
  container,
  viewportSize: { width: 640, height: 360 },
  shape: { type: 'rectangle', aspectRatio: 16 / 9 },
  limits: { minScale: 0.5, maxScale: 6, allowRotation: true },
})

await new Promise((resolve, reject) => {
  if (cropper.ready) return resolve()
  cropper.once('ready', resolve)
  cropper.once('error', ({ error }) => reject(error))
})

cropper.setTransform({ scale: 1.5, rotation: 15 })
const blob = await cropper.crop()
cropper.destroy()
```

Calling `crop()` before `ready` rejects with `Image not loaded`.

## Configuration

| Option | Type | Default | Purpose |
| --- | --- | --- | --- |
| `source` | `File \| Blob \| string \| HTMLImageElement` | required | Image to load. Strings must be non-empty URLs or data URLs. |
| `container` | `HTMLElement` | none | Optional mount target. The instance can also be mounted later. |
| `shape` | `ShapeConfig` | `{ type: 'circle' }` | Built-in `circle`, `rectangle`, or `free` crop shape. `aspectRatio` applies to rectangles. |
| `output` | `Partial<OutputConfig>` | `{ width: 512, height: width, format: 'image/webp', quality: 0.85, fillColor: '#000' }` | Canvas output dimensions and encoding. |
| `limits` | `Partial<TransformLimits>` | `{ minScale: 0.2, maxScale: 10, allowRotation: false }` | Scale range and rotation permission. |
| `initialTransform` | `Partial<Transform>` | fitted image | Initial `x`, `y`, `scale`, and `rotation`. |
| `viewportSize` | `number \| { width, height }` | `360` | Square side or explicit viewport size in CSS pixels. |
| `interactions` | `Array<'drag' \| 'wheel' \| 'pinch' \| 'keyboard'>` | all four | Enabled built-in input handlers. |
| `shapeStrategy` | `IShapeStrategy` | derived from `shape` | Custom mask and clip-region strategy. Overrides `shape`. |
| `customInteractions` | `IInteractionHandler[]` | `[]` | Additional interaction handlers attached to the same context. |
| `theme` | `'light' \| 'dark'` | `'dark'` | Component theme. |
| `locale` | `Partial<CropperLocale>` | English labels | Overrides visible strings. |

`CropperDialog` accepts the same options except `source` and `container`, plus `toolbar`, `confirmText`, `cancelText`, `title`, and an owner-provided `AbortSignal`.

## Instance APIs

### `Cropper`

| Member | Description |
| --- | --- |
| `element` | Viewport element, available after the `ready` event. |
| `ready` | Whether loading and initialization have completed. |
| `on`, `off`, `once` | Typed event subscription methods. `on()` and `once()` return unsubscribe functions. |
| `getTransform()` | Returns the current transform value. |
| `setTransform(partial)` | Applies a partial transform after validation and limit clamping. |
| `reset()` | Restores the fitted transform. |
| `crop()` | Produces an encoded `Blob` according to `output`. |
| `mount(container)` | Mounts an unmounted instance. |
| `destroy()` | Releases object URLs, image work, handlers, DOM ownership, and event subscriptions. |

### `CropperDialog`

| Member | Description |
| --- | --- |
| `result` | `Promise<Blob \| null>` for the one modal session. |
| `element` | Overlay element, detached before `open()`. |
| `state` | `'idle'`, `'open'`, `'closed'`, or `'destroyed'`. |
| `open(container?)` | Mounts the overlay into the supplied container or `document.body` and returns the dialog. |
| `cancel()` | Closes the session and resolves `result` with `null`. |
| `destroy()` | Idempotently releases the dialog and its cropper. |

## Events

| Event | Payload | Meaning |
| --- | --- | --- |
| `ready` | `{ imageSize }` | The source is decoded and interactions are attached. |
| `change` | `{ transform }` | The current transform changed. |
| `crop` | `{ blob, transform }` | Canvas encoding completed. |
| `error` | `{ error }` | Loading, validation, rendering, or encoding failed. |
| `destroy` | none | The instance released its resources. |

## Extension contracts

Implement `IShapeStrategy` to supply a custom mask and clip region. Implement `IInteractionHandler` to add input behavior; `attach(context)` receives transform access, viewport and image sizes, limits, and the viewport element, while `detach()` must release every owned resource. Built-in implementations are exported as examples: `CircleShape`, `RectangleShape`, `FreeShape`, `DragHandler`, `WheelZoomHandler`, `PinchZoomHandler`, and `KeyboardHandler`.

## Validation, limits, and security

- Construction rejects invalid dimensions, transform limits, quality, output formats, fill colors, and malformed extension contracts.
- Output is limited to `16384` pixels per side and `67,108,864` total pixels before allocating a canvas.
- Cross-origin images require CORS permission from their server; otherwise browser canvas security makes `crop()` fail.
- The host decides whether remote source URLs are trusted. The package does not fetch credentials or upload output.
- Always call `destroy()` when the owner is disposed, including error and cancellation paths.

## Demo

Run `npm run demo` in this package, or `npm run demo:cropper` from the workspace root.

## Package entry points

- `@shelamkoff/cropper` — component, dialog, types, strategies, handlers, renderer, toolbar, and stylesheet URL.
- `@shelamkoff/cropper/styles.css` — component styles.

## License

MIT.
