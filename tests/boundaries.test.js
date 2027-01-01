import test from 'node:test'
import assert from 'node:assert/strict'
import { calcFitScale, remapTransformForViewportResize } from '../src/utils.js'
import { Renderer } from '../src/Renderer.js'
import { RectangleShape } from '../src/shapes/RectangleShape.js'
import { WheelZoomHandler } from '../src/interactions/WheelZoomHandler.js'
import { KeyboardHandler } from '../src/interactions/KeyboardHandler.js'

test('fit scale rejects zero, negative, and non-finite dimensions', () => {
  assert.equal(calcFitScale({ width: 200, height: 100 }, { width: 100, height: 100 }), 0.5)
  assert.throws(() => calcFitScale({ width: 0, height: 100 }, { width: 100, height: 100 }), RangeError)
  assert.throws(() => calcFitScale({ width: 100, height: 100 }, { width: NaN, height: 100 }), RangeError)
})

test('responsive remapping preserves the viewport-centre anchor', () => {
  assert.deepEqual(
    remapTransformForViewportResize(
      { x: 20, y: 0, scale: 1.25, rotation: 15 },
      { width: 160, height: 120 },
      { width: 200, height: 100 },
      100 / 120,
    ),
    { x: 50, y: 0, scale: 1.25, rotation: 15 },
  )
})

test('public strategy and interaction constructors validate their numeric domains', () => {
  assert.throws(() => new RectangleShape(0), RangeError)
  assert.throws(() => new WheelZoomHandler({ zoomFactor: 1 }), RangeError)
  assert.throws(() => new KeyboardHandler({ zoomStep: 0 }), RangeError)
})

test('a late PNG fallback resolves or rejects the original render', async () => {
  for (const outcome of ['success', 'null', 'throw']) {
    const png = new Blob(['image'], { type: 'image/png' })
    const ctx = { save() {}, restore() {}, fillRect() {}, translate() {}, scale() {}, drawImage() {} }
    const formats = []
    let finish
    const canvas = {
      getContext: () => ctx,
      toBlob(done, format) {
        formats.push(format)
        if (format === 'image/webp') { finish = done; return }
        if (outcome === 'throw') throw new Error('encoder failed')
        done(outcome === 'null' ? null : png)
      },
    }
    const result = new Renderer().render({
      ownerDocument: { createElement: () => canvas },
      image: { naturalWidth: 100, naturalHeight: 100 },
      transform: { x: 0, y: 0, scale: 1, rotation: 0 },
      clipRegion: { type: 'rect', cx: 50, cy: 50, rx: 50, ry: 50 },
      fitScale: 1,
      outputConfig: { width: 100 },
    })
    finish(null)
    if (outcome === 'success') assert.equal(await result, png)
    else await assert.rejects(result, outcome === 'throw' ? /encoder failed/ : /Failed to create image blob/)
    assert.deepEqual(formats, ['image/webp', 'image/png'])
  }
})

test('renderer rejects unsafe output before allocating a canvas', async () => {
  const renderer = new Renderer()
  const params = {
    image: { naturalWidth: 100, naturalHeight: 100 },
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    clipRegion: { type: 'rect', cx: 50, cy: 50, rx: 50, ry: 50 },
    fitScale: 1,
    outputConfig: { width: 20_000, height: 20_000 },
  }
  await assert.rejects(renderer.render(params), RangeError)
  await assert.rejects(renderer.render({
    ...params,
    outputConfig: { width: 100, format: 'text/html' },
  }), TypeError)
  await assert.rejects(renderer.render({
    ...params,
    outputConfig: { width: 100, fillColor: '' },
  }), TypeError)
})

test('a synchronous PNG fallback failure rejects the pending render after an async encoder failure', async () => {
  const failure = new DOMException('Canvas is no longer available', 'InvalidStateError')
  const context = { save() {}, restore() {}, fillRect() {}, translate() {}, scale() {}, drawImage() {} }
  let finish
  const canvas = {
    getContext: () => context,
    toBlob(callback, format) {
      if (format === 'image/png') throw failure
      finish = callback
    },
  }
  const result = new Renderer().render({
    ownerDocument: { createElement: () => canvas },
    image: { naturalWidth: 100, naturalHeight: 100 },
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    clipRegion: { type: 'rect', cx: 50, cy: 50, rx: 50, ry: 50 },
    fitScale: 1,
    outputConfig: { width: 100, format: 'image/webp' },
  })
  // Native encoders call back after the initial render stack has unwound.
  await Promise.resolve()
  assert.doesNotThrow(() => finish(null))
  await assert.rejects(result, error => error === failure)
})

test('renderer defaults output height to the same width snapshot', async () => {
    const context = { save() {}, restore() {}, fillRect() {}, translate() {}, scale() {}, drawImage() {} }
    const canvas = {
        getContext: () => context,
        toBlob(callback) { callback({ width: this.width, height: this.height }) },
    }
    let reads = 0
    const config = {
        get width() { reads++; return reads === 1 ? 24 : 36 },
        format: 'image/png',
    }
    const result = await new Renderer().render({
        ownerDocument: { createElement: () => canvas },
        image: { naturalWidth: 100, naturalHeight: 100 },
        transform: { x: 0, y: 0, scale: 1, rotation: 0 },
        clipRegion: { type: 'rect', cx: 50, cy: 50, rx: 50, ry: 50 },
        fitScale: 1,
        outputConfig: config,
    })
    assert.deepEqual(result, { width: 24, height: 24 })
    assert.equal(reads, 1)
})

test('renderer validates and draws the same captured geometry', async () => {
    const reads = {}
    const record = (initial, changed) => {
        const prototype = {}
        for (const [field, value] of Object.entries(initial)) {
            Object.defineProperty(prototype, field, {
                get() {
                    reads[field] = (reads[field] ?? 0) + 1
                    return reads[field] === 1 ? value : changed[field]
                },
            })
        }
        return Object.create(prototype)
    }
    const calls = []
    const context = {
        save() {}, restore() {}, fillRect() {},
        translate(...args) { calls.push(['translate', ...args]) },
        scale(...args) { calls.push(['scale', ...args]) },
        drawImage(_image, ...args) { calls.push(['drawImage', ...args]) },
        rotate(...args) { calls.push(['rotate', ...args]) },
    }
    const blob = new Blob(['fixture'], { type: 'image/png' })
    const canvas = {
        getContext: () => context,
        toBlob(callback) { callback(blob) },
    }
    const actual = await new Renderer().render({
        ownerDocument: { createElement: () => canvas },
        image: record({ naturalWidth: 80, naturalHeight: 40 }, { naturalWidth: 160, naturalHeight: 80 }),
        transform: record({ x: 6, y: 8, scale: 1.25, rotation: 0 }, { x: 12, y: 16, scale: 2, rotation: 30 }),
        clipRegion: record({ type: 'rect', cx: 30, cy: 20, rx: 30, ry: 20 }, { type: 'rect', cx: 60, cy: 40, rx: 60, ry: 40 }),
        fitScale: 1,
        outputConfig: { width: 60, height: 40, format: 'image/png' },
    })
    assert.equal(actual, blob)
    assert.deepEqual(calls, [
        ['translate', 30, 20], ['scale', 1, 1], ['drawImage', -24, -12, 100, 50],
    ])
    assert.deepEqual(reads, Object.fromEntries(
        ['naturalWidth', 'naturalHeight', 'type', 'cx', 'cy', 'rx', 'ry', 'x', 'y', 'scale', 'rotation'].map(field => [field, 1]),
    ))
})

test('renderer rejects initially invalid geometry without re-reading it or allocating a canvas', async () => {
    const base = {
        image: { naturalWidth: 80, naturalHeight: 40 },
        transform: { x: 0, y: 0, scale: 1, rotation: 0 },
        clipRegion: { type: 'rect', cx: 40, cy: 20, rx: 40, ry: 20 },
        fitScale: 1,
        outputConfig: { width: 80, height: 40, format: 'image/png' },
    }
    for (const [owner, field, invalid] of [
        ['image', 'naturalWidth', 0], ['image', 'naturalHeight', NaN],
        ['clipRegion', 'type', 'unknown'], ['clipRegion', 'rx', 0], ['clipRegion', 'ry', -1],
        ['clipRegion', 'cx', NaN], ['clipRegion', 'cy', Infinity],
        ['transform', 'scale', 0], ['transform', 'rotation', NaN],
        ['transform', 'x', Infinity], ['transform', 'y', NaN],
    ]) {
        let reads = 0, allocated = 0
        const options = { ...base, [owner]: { ...base[owner] },
            ownerDocument: { createElement() { allocated++; throw new Error('unexpected allocation') } } }
        Object.defineProperty(options[owner], field, { get() { return ++reads === 1 ? invalid : base[owner][field] } })
        const error = owner === 'image' ? RangeError : TypeError
        await assert.rejects(new Renderer().render(options), error)
        assert.equal(reads, 1)
        assert.equal(allocated, 0)
    }
})
