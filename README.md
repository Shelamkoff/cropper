# @shelamkoff/cropper

[![npm version](https://img.shields.io/npm/v/%40shelamkoff%2Fcropper)](https://www.npmjs.com/package/@shelamkoff/cropper)
[![Live demo](https://img.shields.io/badge/demo-live-4357b4)](https://shelamkoff.github.io/cropper/)
[![MIT license](https://img.shields.io/badge/license-MIT-2ea44f)](./LICENSE)

Framework-agnostic image cropper with modal and inline modes, immutable transform state, replaceable crop shapes and interactions, and configurable canvas output. Published as an ESM package for modern browsers.

[Live demo](https://shelamkoff.github.io/cropper/) · [npm](https://www.npmjs.com/package/@shelamkoff/cropper) · [Русская версия](./README.ru.md)

## Highlights

- Ready-to-use modal dialog and embeddable inline cropper.
- Circle, rectangle, and free crop shapes with extensible strategy contracts.
- Drag, wheel and pinch zoom, rotation, keyboard controls, and touch input.
- Configurable canvas output with explicit lifecycle and resource cleanup.

## Installation

```bash
npm install @shelamkoff/cropper @shelamkoff/event-bus
```

Import the styles once:

```js
import '@shelamkoff/cropper/styles.css'
```

`@shelamkoff/event-bus` is a runtime dependency. `cropperStylesUrl` is exported for hosts that inject a stylesheet link dynamically.

In development, Vite resolves the CSS asset with `?url` even when dependencies are prebundled. For bundlers without `?url` support, use the standard ESM entry and import `@shelamkoff/cropper/styles.css` directly.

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

`result` settles exactly once. Confirmation resolves it with a `Blob`; cancellation, an aborted `signal`, or destruction resolves it with `null`. Closing the topmost dialog restores the control that invoked it when that control is still focusable inside the surviving dialog, falling back to that dialog if needed. Closing the last dialog restores its connected host control. Independently loaded copies of the same compatible dialog implementation share the topmost modal stack in their owner document; different documents remain independent. The shared stack and its keyboard listener are released when the final dialog and any retiring cleanup finish. Custom controls can consume Escape or Tab using `preventDefault()`; the dialog handles only events that have not already been consumed. The modal’s managed positive tab sequence keeps named radio buttons in each form as one stop: the checked eligible radio, or the focused or first eligible member when none is checked. A positive-tabindex open shadow host keeps its internal native Tab sequence; the modal manages entry and exit, including reverse entry into its last control. Closed inner shadow roots are not inspected. Native implicit scroll stops in that positive scope are used only when the browser can focus them, without assigning a tabindex; otherwise dialog entry and exit fall back to the next available control.

An empty or whitespace-only visible title hides the heading; the dialog still has the nonblank localized `locale.title` or the default accessible name “Crop image”. Blank action labels fall back to their nonblank localized or English defaults so dialog and toolbar controls remain named. Dialog and visible-title IDs are opaque and retained on open unless they conflict with an existing ID in the destination tree or document. Only the dialog-owned title reference is updated; other authored accessible-name references are preserved. Avoid introducing duplicate IDs after mounting.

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

Calling `setTransform()` before the initial fitted image geometry exists throws `Image geometry not initialized` without changing the provisional state or emitting a change event. Use `initialTransform` for pre-load configuration, or wait for `ready`. An interaction attached after fitting can still edit the transform before `ready`; a pre-fit `reset()` is a harmless no-op.

A connected, measurable viewport reconciles its resolved CSS content box before `ready` or a synchronous `mount()` returns. Hidden, detached, or unresolved layouts retain the configured geometry until the native resize observer can measure them; subsequent layout changes and native subpixel refinements remain observer-driven.

The owned image preview is not clamped by generic host image max-width or max-height rules. Its rendered width and height follow the crop transform, so the preview matches the encoded crop.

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
| `locale` | `Partial<CropperLocale>` | English labels | Overrides visible strings and the accessible crop area name (`viewportLabel`). |

`CropperDialog` accepts the same options except `source` and `container`, plus `toolbar`, `confirmText`, `cancelText`, `title`, and an owner-provided `AbortSignal`.

When `interactions` excludes both `drag` and `pinch` and no custom interactions are supplied, the viewport leaves native touch gestures (such as page scrolling) available. Wheel and keyboard interactions remain independently configurable. The default drag/pinch surface and custom interactions retain the existing touch-gesture ownership.

The keyboard-focusable crop area is exposed as a named group. Set `locale.viewportLabel` to localize its accessible name; missing or blank labels use “Image crop area”.

When a native scrollable region in a custom mask is on the keyboard event’s composed path, its arrow keys remain native on its scrollable axis, including at the scroll boundary. The viewport keyboard controls, zoom and rotation remain available. Pinch gestures include contacts on content assigned to slots owned by the crop viewport, but exclude contacts in sibling slots or elsewhere in the document.

In rectangular output, a circular crop fits the shorter side and is centered on the canvas. The surrounding area uses `fillColor`.

For a decoded responsive image element (`srcset` or `picture`) using a blob URL, the cropper retains the selected resource’s physical pixels when the owner window can produce the decoded bitmap and encode its full-size canvas. This works even if the caller has already revoked the URL. If those native operations are unavailable, it retains the synchronous density-corrected snapshot instead. The `ready.imageSize` reports the dimensions of the owned image; viewport coordinates remain CSS pixels.

To customize the component colors in either theme, set `--oe-cropper-dialog-bg`, `--oe-cropper-text`, `--oe-cropper-text-muted`, `--oe-cropper-border`, `--oe-cropper-surface`, `--oe-cropper-mask-color` or `--oe-cropper-btn-hover` on a host ancestor or on the component. These tokens take precedence over the corresponding project-wide fallbacks and theme defaults, whether light styling comes from the option or the host theme.

The standalone `Toolbar` uses the same toolbar colors and CSS tokens without requiring a cropper viewport or dialog. Add `oe-theme-light` to the toolbar element or an ancestor for light styling. A toolbar inside a cropper continues to inherit that component’s palette. Each toolbar captures its scale limits and rotation option on construction, so its native range and later `updateScale()` calls use the same interval.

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

Event listeners are called without an owning object (strict functions receive `this === undefined`). Bind methods that need their instance; keep the bound function when using `off()`, or use the disposer returned by `on()` or `once()`.

## Extension contracts

Implement `IShapeStrategy` to supply a custom mask and clip region. Implement `IInteractionHandler` to add input behavior; `attach(context)` receives transform access, viewport and image sizes, limits, and the viewport element, while `detach()` must release every owned resource. Size and limit reads from a Cropper-owned interaction context return independent, mutable value snapshots of current state; editing a returned object does not change the cropper. Use `setTransform()` for transform updates. Built-in implementations are exported as examples: `CircleShape`, `RectangleShape`, `FreeShape`, `DragHandler`, `WheelZoomHandler`, `PinchZoomHandler`, and `KeyboardHandler`.

`TransformState.equals(other)` compares immutable stored values for states from the same module. It also compares public coordinates of compatible states from independently evaluated package copies or iframe modules.

The exported `Renderer.render()` reads each image dimension, clip-region field and transform coordinate once for validation and drawing within the same invocation.

The standalone `Toolbar.onAction` callback receives the toolbar as its `this` value, unlike Cropper event listeners. Arrow functions and bound callbacks retain their own receiver semantics; bind a method that needs another owner.

## Validation, limits, and security

- Construction rejects invalid dimensions, transform limits, quality, output formats, fill colors, and malformed extension contracts.
- Output is limited to `16384` pixels per side and `67,108,864` total pixels before allocating a canvas.
- Cross-origin images require CORS permission from their server; otherwise browser canvas security makes `crop()` fail.
- The host decides whether remote source URLs are trusted. The package does not fetch credentials or upload output.
- Always call `destroy()` when the owner is disposed, including error and cancellation paths.

## Demo

[Open the live demo](https://shelamkoff.github.io/cropper/) to try modal and inline modes, every built-in crop shape, zoom, rotation, and canvas output.

To run the same demo locally:

```bash
npm install
npm run demo
```

Open `http://127.0.0.1:4173/demo.html`.

## Package entry points

- `@shelamkoff/cropper` — component, dialog, types, strategies, handlers, renderer, toolbar, and stylesheet URL.
- `@shelamkoff/cropper/styles.css` — component styles.

## License

MIT.

### Same-origin iframes

Pass `ownerDocument: iframe.contentDocument` to `Cropper` or `CropperDialog` to use the iframe's DOM and browser APIs. Inline cropper instances infer the document from their initial container or image element when omitted. Mounting an existing instance into a different document is rejected; create a new instance instead. Custom shapes receive the owner document as the second `renderMask` argument.
