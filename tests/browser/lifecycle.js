function installTracker() {
  const originalAdd = EventTarget.prototype.addEventListener
  const originalRemove = EventTarget.prototype.removeEventListener
  const listeners = []

  EventTarget.prototype.addEventListener = function (type, listener, options) {
    originalAdd.call(this, type, listener, options)
    if (this !== document || !listener) return
    const capture = typeof options === 'boolean' ? options : !!options?.capture
    if (!listeners.some(record => record.active && record.type === type && record.listener === listener && record.capture === capture)) {
      listeners.push({ type, listener, capture, active: true })
    }
  }

  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    originalRemove.call(this, type, listener, options)
    if (this !== document || !listener) return
    const capture = typeof options === 'boolean' ? options : !!options?.capture
    const record = listeners.find(item => item.active && item.type === type && item.listener === listener && item.capture === capture)
    if (record) record.active = false
  }

  const urls = new Set()
  const originalCreateObjectURL = URL.createObjectURL.bind(URL)
  const originalRevokeObjectURL = URL.revokeObjectURL.bind(URL)
  URL.createObjectURL = value => {
    const url = originalCreateObjectURL(value)
    urls.add(url)
    return url
  }
  URL.revokeObjectURL = url => {
    urls.delete(String(url))
    originalRevokeObjectURL(url)
  }

  return {
    snapshot: () => ({
      documentListeners: listeners.filter(record => record.active).length,
      objectUrls: urls.size,
    }),
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function assertThrows(operation, message) {
  let threw = false
  try { operation() } catch { threw = true }
  assert(threw, message)
}

function assertSnapshot(actual, expected, label) {
  assert(
    actual.documentListeners === expected.documentListeners && actual.objectUrls === expected.objectUrls,
    `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  )
}

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

async function waitUntil(predicate, label, timeoutMs = 2000) {
  const deadline = performance.now() + timeoutMs
  while (!predicate()) {
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${label}`)
    await delay(20)
  }
}

const tracker = installTracker()
const { Cropper, CropperDialog, DragHandler } = await import('../../src/index.js')
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+Av7lWQAAAABJRU5ErkJggg=='
const coreShapeName = new URL(location.href).searchParams.get('coreShape')

async function run() {
  const baseline = tracker.snapshot()
  const source = await (await fetch(pixel)).blob()

  assertThrows(() => new Cropper({ source: pixel, limits: { allowRotation: 'yes' }, interactions: [] }), 'non-boolean allowRotation was accepted')
  assertThrows(() => new Cropper({ source: pixel, interactions: ['unknown'] }), 'unknown interaction was deferred until image load')
  assertThrows(() => new Cropper({ source: pixel, customInteractions: [{}], interactions: [] }), 'invalid custom interaction contract was accepted')
  assertThrows(() => new Cropper({ source: pixel, output: 'invalid', interactions: [] }), 'non-object output config was accepted')

  if (!coreShapeName) {
    const dragTarget = document.createElement('div')
    dragTarget.setPointerCapture = () => {}
    dragTarget.releasePointerCapture = () => {}
    dragTarget.hasPointerCapture = () => false
    let transform = { x: 0, y: 0, scale: 1, rotation: 0 }
    const drag = new DragHandler()
    drag.attach({
      viewportElement: dragTarget,
      getTransform: () => ({ ...transform }),
      setTransform: next => { transform = { ...transform, ...next } },
    })
    dragTarget.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 }))
    dragTarget.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, pointerType: 'mouse', clientX: 100, clientY: 100 }))
    dragTarget.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, pointerType: 'mouse' }))
    assert(transform.x === 0 && transform.y === 0, 'foreign pointer changed drag state')
    dragTarget.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 20, clientY: 25 }))
    assert(transform.x === 10 && transform.y === 15, 'active pointer no longer controlled drag')
    dragTarget.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType: 'mouse' }))
    drag.detach()

    transform = { x: 0, y: 0, scale: 1, rotation: 0 }
    drag.attach({
      viewportElement: dragTarget,
      getTransform: () => ({ ...transform }),
      setTransform: next => { transform = { ...transform, ...next } },
    })
    dragTarget.dispatchEvent(new PointerEvent('pointerdown', {
      pointerId: 3, pointerType: 'touch', isPrimary: true, button: 0, clientX: 10, clientY: 10,
    }))
    dragTarget.dispatchEvent(new PointerEvent('pointerdown', {
      pointerId: 4, pointerType: 'touch', isPrimary: false, button: 0, clientX: 20, clientY: 20,
    }))
    dragTarget.dispatchEvent(new PointerEvent('pointermove', {
      pointerId: 3, pointerType: 'touch', isPrimary: true, clientX: 40, clientY: 40,
    }))
    assert(transform.x === 0 && transform.y === 0, 'primary drag continued while pinch owned the gesture')
    drag.detach()
  }

  if (coreShapeName) {
    const shapes = {
      circle: { type: 'circle' },
      rectangle: { type: 'rectangle', aspectRatio: 16 / 9 },
      free: { type: 'free' },
    }
    const shape = shapes[coreShapeName]
    assert(shape, `unknown core shape ${coreShapeName}`)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const cropper = new Cropper({
      source: pixel,
      shape,
      viewportSize: { width: 160, height: 120 },
      output: { width: 32, height: 24, format: 'image/png' },
      limits: { allowRotation: true },
      interactions: [],
    })
    cropper.mount(container)
    await new Promise((resolve, reject) => {
      if (cropper.ready) { resolve(); return }
      cropper.once('ready', resolve)
      cropper.once('error', ({ error }) => reject(error))
    })
    assert(cropper.ready && container.contains(cropper.element), `${shape.type} mount-before-ready failed`)
    cropper.setTransform({ scale: 1.25, rotation: 15 })
    assert(cropper.getTransform().scale === 1.25, `${shape.type} transform update failed`)
    const blob = await cropper.crop()
    const bitmap = await createImageBitmap(blob)
    assert(bitmap.width === 32 && bitmap.height === 24, `${shape.type} output dimensions changed`)
    bitmap.close()
    cropper.reset()
    cropper.destroy()
    assert(!cropper.ready && cropper.element === null, `${shape.type} destroy state mismatch`)
    container.remove()
    assertSnapshot(tracker.snapshot(), baseline, `${shape.type} core crop leaked resources`)
    return {
      coreShape: shape.type,
      output: { width: 32, height: 24, type: 'image/png' },
      contracts: ['mount-before-ready', 'transform', 'crop', 'reset', 'destroy'],
    }
  }

  let customShapeDestroyCount = 0
  const pendingShapeImage = new Image()
  const pendingCropper = new Cropper({
    source: pendingShapeImage,
    interactions: [],
    shapeStrategy: {
      renderMask: () => document.createElement('div'),
      getClipRegion: () => ({ type: 'rect', cx: 1, cy: 1, rx: 1, ry: 1 }),
      update() {},
      destroy() { customShapeDestroyCount++ },
    },
  })
  pendingCropper.destroy()
  await delay(0)
  assert(customShapeDestroyCount === 1, 'destroy-before-ready did not clean up the custom shape')
  assertSnapshot(tracker.snapshot(), baseline, 'destroy-before-ready core crop leaked resources')

  const cancelled = new CropperDialog(source, { title: 'Cancel' })
  assert(cancelled.state === 'idle', 'new dialog is not idle')
  assert(!cancelled.element.isConnected, 'idle dialog was mounted')
  assertSnapshot(tracker.snapshot(), baseline, 'idle dialog created resources')
  cancelled.open()
  assert(cancelled.state === 'open' && cancelled.element.isConnected, 'dialog did not open')
  assert(tracker.snapshot().objectUrls === baseline.objectUrls + 1, 'open dialog did not own its object URL')
  assert(tracker.snapshot().documentListeners === baseline.documentListeners + 1, 'dialog key listener missing')
  cancelled.cancel()
  assert(await cancelled.result === null, 'cancel did not resolve with null')
  assert(cancelled.state === 'closed' && !cancelled.element.isConnected, 'cancel did not close the dialog')
  assertSnapshot(tracker.snapshot(), baseline, 'cancel leaked resources')
  cancelled.destroy()
  assert(cancelled.state === 'destroyed', 'destroy after close did not transition state')

  const unopened = new CropperDialog(source, { title: 'Never opened' })
  unopened.destroy()
  assert(await unopened.result === null, 'destroy-before-open did not settle result')
  assert(unopened.state === 'destroyed', 'destroy-before-open state mismatch')
  assertSnapshot(tracker.snapshot(), baseline, 'destroy-before-open leaked resources')

  const pendingImage = new Image()
  const earlyConfirm = new CropperDialog(pendingImage, { title: 'Loading' }).open()
  const earlyConfirmButton = earlyConfirm.element.querySelector('.oe-cropper-btn--confirm')
  assert(earlyConfirmButton.disabled, 'confirm was enabled before image readiness')
  earlyConfirmButton.click()
  await delay(20)
  assert(earlyConfirm.state === 'open', 'early confirm closed the loading dialog')
  earlyConfirm.cancel()
  assert(await earlyConfirm.result === null, 'loading dialog cancel did not settle')
  assertSnapshot(tracker.snapshot(), baseline, 'loading dialog leaked resources')

  const invalid = new CropperDialog('data:image/png;base64,invalid', { title: 'Invalid' }).open()
  assert(await Promise.race([
    invalid.result,
    delay(2000).then(() => 'timeout'),
  ]) !== 'timeout', 'invalid image left the dialog pending')
  assert(invalid.state === 'closed' && !invalid.element.isConnected, 'invalid image did not close cleanly')
  assertSnapshot(tracker.snapshot(), baseline, 'invalid image leaked resources')

  const controller = new AbortController()
  const aborted = new CropperDialog(source, { signal: controller.signal })
  aborted.open()
  controller.abort()
  assert(await aborted.result === null, 'AbortSignal did not settle result')
  assert(aborted.state === 'closed', 'AbortSignal did not cancel the dialog')
  assertSnapshot(tracker.snapshot(), baseline, 'AbortSignal leaked resources')

  const alreadyAbortedController = new AbortController()
  alreadyAbortedController.abort()
  const alreadyAborted = new CropperDialog(source, { signal: alreadyAbortedController.signal })
  alreadyAborted.open()
  assert(await alreadyAborted.result === null, 'pre-aborted signal did not settle result')
  assert(alreadyAborted.state === 'closed' && !alreadyAborted.element.isConnected, 'pre-aborted dialog opened')
  assertSnapshot(tracker.snapshot(), baseline, 'pre-aborted signal leaked resources')

  const focusOwner = document.createElement('button')
  focusOwner.textContent = 'Open cropper'
  document.body.appendChild(focusOwner)
  focusOwner.focus()
  const confirmed = new CropperDialog(source, {
    title: 'Confirm',
    output: { width: 16, height: 16, format: 'image/png' },
  }).open()
  await waitUntil(
    () => !!confirmed.element.querySelector('.oe-cropper-viewport'),
    'Cropper initialization',
  )
  await delay(0)
  assert(confirmed.element.querySelector('.oe-cropper-dialog') === document.activeElement, 'dialog did not receive focus')
  assert(!confirmed.element.querySelector('.oe-cropper-btn--confirm').disabled, 'confirm stayed disabled after ready')
  assert(!confirmed.element.querySelector('.oe-cropper-toolbar button').disabled, 'toolbar stayed disabled after ready')

  const firstFocusable = confirmed.element.querySelector('.oe-cropper-viewport')
  const lastFocusable = confirmed.element.querySelector('.oe-cropper-btn--confirm')
  lastFocusable.focus()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
  assert(document.activeElement === firstFocusable, 'Tab escaped the modal dialog')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
  assert(document.activeElement === lastFocusable, 'Shift+Tab escaped the modal dialog')

  confirmed.element.querySelector('.oe-cropper-btn--confirm').click()
  const cropped = await confirmed.result
  assert(cropped instanceof Blob && cropped.type === 'image/png', 'confirm did not return a PNG Blob')
  assert(confirmed.state === 'closed', 'confirm did not close the dialog')
  await delay(0)
  assert(document.activeElement === focusOwner, 'dialog did not restore owner focus')
  focusOwner.remove()
  assertSnapshot(tracker.snapshot(), baseline, 'confirm leaked resources')

  const customHost = document.createElement('section')
  document.body.appendChild(customHost)
  const minimal = new CropperDialog(source, {
    toolbar: false,
    theme: 'light',
    title: '',
    locale: { title: 'Accessible cropper' },
  }).open(customHost)
  assert(customHost.contains(minimal.element), 'custom dialog container was ignored')
  assert(minimal.element.classList.contains('oe-theme-light'), 'dialog theme was ignored')
  assert(!minimal.element.querySelector('.oe-cropper-toolbar'), 'toolbar:false was ignored')
  assert(minimal.element.querySelector('.oe-cropper-dialog').getAttribute('aria-label') === 'Accessible cropper', 'title fallback is inaccessible')
  minimal.element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  assert(await minimal.result === null, 'overlay click did not cancel')
  customHost.remove()
  assertSnapshot(tracker.snapshot(), baseline, 'minimal dialog leaked resources')

  const first = new CropperDialog(source, { title: 'First' }).open()
  const second = new CropperDialog(source, { title: 'Second' }).open()
  assert(tracker.snapshot().documentListeners === baseline.documentListeners + 1, 'dialog stack duplicated global listener')
  for (const flags of [{ isComposing: true }, { keyCode: 229 }]) {
    const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...flags })
    document.dispatchEvent(key)
    assert(!key.defaultPrevented && second.state === 'open', 'IME Escape closed the top dialog')
  }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert(await second.result === null, 'Escape did not close the top dialog')
  assert(second.state === 'closed' && first.state === 'open', 'Escape closed the wrong dialog stack')
  assert(tracker.snapshot().objectUrls === baseline.objectUrls + 1, 'top dialog cleanup affected the remaining dialog')
  first.destroy()
  assert(await first.result === null, 'stack owner destroy did not settle result')
  assertSnapshot(tracker.snapshot(), baseline, 'dialog stack leaked resources')

  return {
    states: ['idle', 'open', 'closed', 'destroyed'],
    operations: [
      'confirm', 'cancel', 'destroy-before-open', 'destroy-before-ready',
      'AbortSignal', 'top-most Escape', 'focus trap/restore', 'invalid source',
    ],
    resources: ['document keydown', 'object URLs', 'overlay DOM'],
  }
}

const result = document.querySelector('#result')
try {
  const summary = await run()
  document.body.dataset.status = 'pass'
  result.textContent = JSON.stringify(summary)
} catch (error) {
  document.body.dataset.status = 'fail'
  result.textContent = error?.stack || String(error)
}
