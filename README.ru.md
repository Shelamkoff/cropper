# @shelamkoff/cropper

[![версия npm](https://img.shields.io/npm/v/%40shelamkoff%2Fcropper)](https://www.npmjs.com/package/@shelamkoff/cropper)
[![Онлайн-демо](https://img.shields.io/badge/demo-live-4357b4)](https://shelamkoff.github.io/cropper/)
[![Лицензия MIT](https://img.shields.io/badge/license-MIT-2ea44f)](./LICENSE)

Независимый от фреймворков компонент кадрирования изображений с модальным и встроенным режимами, неизменяемым состоянием преобразования, заменяемыми формами и обработчиками ввода, а также настраиваемым выводом через canvas. Поставляется как ESM-пакет для современных браузеров.

[Онлайн-демо](https://shelamkoff.github.io/cropper/) · [npm](https://www.npmjs.com/package/@shelamkoff/cropper) · [English README](./README.md)

## Возможности

- Готовое модальное окно и встраиваемый в страницу компонент.
- Круглая, прямоугольная и свободная формы с расширяемыми контрактами стратегий.
- Перетаскивание, масштабирование колесом и жестом, поворот, клавиатура и сенсорный ввод.
- Настраиваемый canvas-результат с явным жизненным циклом и освобождением ресурсов.

## Установка

```bash
npm install @shelamkoff/cropper @shelamkoff/event-bus
```

Один раз подключите стили:

```js
import '@shelamkoff/cropper/styles.css'
```

`@shelamkoff/event-bus` является обязательной зависимостью времени выполнения. Для динамического создания `<link>` пакет экспортирует `cropperStylesUrl`.

В режиме разработки Vite получает адрес CSS через `?url`, в том числе при предварительной сборке зависимостей. Если ваш сборщик не поддерживает `?url`, используйте обычный импорт `@shelamkoff/cropper/styles.css` и стандартную точку входа ESM.

## Быстрый старт с модальным окном

`CropperDialog` управляет затемнением, фокусом, кнопками, экземпляром кадрирования и очисткой ресурсов:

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

`result` завершается ровно один раз. Подтверждение возвращает `Blob`, а отмена, срабатывание `signal` или уничтожение — `null`. При закрытии верхнего диалога восстанавливается фокус на вызвавшем его элементе, если он ещё доступен в оставшемся диалоге; иначе фокус получает сам диалог. При закрытии последнего диалога фокус возвращается на подключённый элемент-хозяин. Пользовательские элементы могут обработать Escape или Tab через `preventDefault()`; диалог обрабатывает только события, не обработанные ранее.

## Встраиваемый компонент

Используйте `Cropper`, когда окружающий интерфейс принадлежит приложению:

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

Вызов `crop()` до события `ready` отклоняет обещание с ошибкой `Image not loaded`.

## Конфигурация

| Параметр | Тип | По умолчанию | Назначение |
| --- | --- | --- | --- |
| `source` | `File \| Blob \| string \| HTMLImageElement` | обязательный | Исходное изображение. Строка должна содержать непустой URL или data URL. |
| `container` | `HTMLElement` | отсутствует | Необязательный контейнер. Экземпляр также можно смонтировать позже. |
| `shape` | `ShapeConfig` | `{ type: 'circle' }` | Встроенная форма `circle`, `rectangle` или `free`. Для прямоугольника применяется `aspectRatio`. |
| `output` | `Partial<OutputConfig>` | `{ width: 512, height: width, format: 'image/webp', quality: 0.85, fillColor: '#000' }` | Размеры и кодирование результата. |
| `limits` | `Partial<TransformLimits>` | `{ minScale: 0.2, maxScale: 10, allowRotation: false }` | Диапазон масштаба и разрешение поворота. |
| `initialTransform` | `Partial<Transform>` | изображение вписано | Начальные `x`, `y`, `scale` и `rotation`. |
| `viewportSize` | `number \| { width, height }` | `360` | Сторона квадратной или размеры прямоугольной области в CSS-пикселях. |
| `interactions` | `Array<'drag' \| 'wheel' \| 'pinch' \| 'keyboard'>` | все четыре | Включённые встроенные способы управления. |
| `shapeStrategy` | `IShapeStrategy` | создаётся из `shape` | Пользовательская стратегия маски и области кадрирования. Заменяет `shape`. |
| `customInteractions` | `IInteractionHandler[]` | `[]` | Дополнительные обработчики ввода. |
| `theme` | `'light' \| 'dark'` | `'dark'` | Тема компонента. |
| `locale` | `Partial<CropperLocale>` | английские строки | Переопределяет видимые подписи и доступное имя области кадрирования (`viewportLabel`). |

`CropperDialog` принимает те же параметры, кроме `source` и `container`, а также `toolbar`, `confirmText`, `cancelText`, `title` и принадлежащий приложению `AbortSignal`.

Область кадрирования, доступная с клавиатуры, представлена как именованная группа. Для локализации доступного имени используйте `locale.viewportLabel`: если значение отсутствует или пустое, используется «Image crop area».

При прямоугольном экспорте круг размещается по центру и вписывается в меньшую сторону. Остальная область заполняется цветом `fillColor`.

## API экземпляров

### `Cropper`

| Член API | Описание |
| --- | --- |
| `element` | Элемент рабочей области, доступный после события `ready`. |
| `ready` | Признак завершённой загрузки и инициализации. |
| `on`, `off`, `once` | Методы подписки на типизированные события. `on()` и `once()` возвращают функцию отписки. |
| `getTransform()` | Возвращает текущее преобразование. |
| `setTransform(partial)` | Применяет частичное преобразование с проверкой и ограничением значений. |
| `reset()` | Возвращает преобразование вписанного изображения. |
| `crop()` | Создаёт закодированный `Blob` согласно `output`. |
| `mount(container)` | Монтирует ещё не смонтированный экземпляр. |
| `destroy()` | Освобождает объектные URL, загрузку изображения, обработчики, DOM и подписки. |

### `CropperDialog`

| Член API | Описание |
| --- | --- |
| `result` | `Promise<Blob \| null>` одной модальной сессии. |
| `element` | Элемент затемнения, отсоединённый до `open()`. |
| `state` | `'idle'`, `'open'`, `'closed'` или `'destroyed'`. |
| `open(container?)` | Монтирует окно в переданный контейнер или `document.body` и возвращает диалог. |
| `cancel()` | Закрывает сессию и завершает `result` значением `null`. |
| `destroy()` | Безопасно освобождает диалог и его компонент при повторных вызовах. |

## События

| Событие | Данные | Значение |
| --- | --- | --- |
| `ready` | `{ imageSize }` | Исходник декодирован, обработчики подключены. |
| `change` | `{ transform }` | Текущее преобразование изменилось. |
| `crop` | `{ blob, transform }` | Кодирование результата завершено. |
| `error` | `{ error }` | Ошибка загрузки, проверки, отрисовки или кодирования. |
| `destroy` | нет | Экземпляр освободил ресурсы. |

## Контракты расширения

Реализуйте `IShapeStrategy`, чтобы добавить собственную маску и область кадрирования. Реализуйте `IInteractionHandler`, чтобы добавить способ управления: `attach(context)` получает доступ к преобразованию, размерам изображения и области, ограничениям и DOM-элементу, а `detach()` обязан освободить все принадлежащие обработчику ресурсы. Встроенные реализации экспортируются как примеры: `CircleShape`, `RectangleShape`, `FreeShape`, `DragHandler`, `WheelZoomHandler`, `PinchZoomHandler` и `KeyboardHandler`.

## Проверки, ограничения и безопасность

- Конструктор отклоняет некорректные размеры, ограничения, качество, формат, цвет фона и неправильные контракты расширений.
- До создания canvas результат ограничивается `16384` пикселями на сторону и `67 108 864` пикселями суммарно.
- Для удалённого изображения сервер должен разрешать CORS, иначе защита canvas в браузере приведёт к ошибке `crop()`.
- Приложение само определяет доверие к удалённым URL. Пакет не передаёт учётные данные и не загружает результат на сервер.
- Вызывайте `destroy()` при уничтожении владельца, включая ветви ошибки и отмены.

## Демо

[Откройте онлайн-демо](https://shelamkoff.github.io/cropper/), чтобы проверить модальный и встроенный режимы, все формы кадрирования, масштабирование, поворот и canvas-результат.

Для локального запуска той же страницы:

```bash
npm install
npm run demo
```

Откройте `http://127.0.0.1:4173/demo.html`.

## Точки входа пакета

- `@shelamkoff/cropper` — компонент, диалог, типы, стратегии, обработчики, отрисовщик, панель управления и URL стилей.
- `@shelamkoff/cropper/styles.css` — стили компонента.

## Лицензия

MIT.

### Same-origin iframe

Передайте `ownerDocument: iframe.contentDocument` в `Cropper` или `CropperDialog`, чтобы использовать DOM и браузерные API iframe. Inline Cropper по умолчанию определяет документ по исходному контейнеру или элементу изображения. Для переноса в другой документ создайте новый экземпляр. Пользовательские стратегии фигур получают документ вторым аргументом `renderMask`.
