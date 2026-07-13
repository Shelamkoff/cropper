# @shelamkoff/cropper

Независимый от фреймворков кроппер с неизменяемыми transform-данными, сменными формами, стратегиями ввода, canvas-выводом и собственным lifecycle модального окна.

[English README](./README.md)

## Установка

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
const blob = await dialog.result // Blob или null после cancel/destroy
dialog.destroy()
```

Низкоуровневый `Cropper` принимает `source`, `container`, `viewportSize`, `limits`, `initialTransform`, стандартные `interactions` и пользовательские стратегии. События `ready`, `change`, `crop`, `error` и `destroy` доступны через `on()`.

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

Вызов `crop()` до `ready` отклоняется с `Image not loaded`. Источником может быть непустой URL/data URL, `Blob`, `File` или `HTMLImageElement`. Встроенные формы: `circle`, `rectangle`, `free`; interactions: `drag`, `wheel`, `pinch`, `keyboard`.

`cropperStylesUrl` содержит URL package CSS. Конструктор проверяет размеры viewport/output, limits, quality, format, fill color и контракты стратегий. Перед созданием canvas ограничиваются сторона `16384px` и площадь `67,108,864` пикселя. `destroy()` освобождает object URLs, загрузку изображения, обработчики, фокус и modal DOM.

Пакет `1.0.0` распространяется как ESM, зависит от `@shelamkoff/event-bus` и использует лицензию MIT.
