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
