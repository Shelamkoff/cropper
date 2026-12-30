import test from 'node:test'
import assert from 'node:assert/strict'
import { TransformState } from '../src/TransformState.js'

test('transform values are immutable and zoom preserves its pivot', () => {
  const state = new TransformState(10, 20, 1, 0)
  const zoomed = state.withZoom(2, 50, 50)
  assert.deepEqual(state.toPlain(), { x: 10, y: 20, scale: 1, rotation: 0 })
  assert.deepEqual(zoomed.toPlain(), { x: -30, y: -10, scale: 2, rotation: 0 })
})

test('clamp enforces scale and rotation limits', () => {
  const state = new TransformState(0, 0, 20, 45)
  assert.deepEqual(
    state.clamp({ minScale: 0.2, maxScale: 10, allowRotation: false }).toPlain(),
    { x: 0, y: 0, scale: 10, rotation: 0 },
  )
})

test('invalid transforms are rejected at the value-object boundary', () => {
  assert.throws(() => new TransformState(0, 0, 0, 0), RangeError)
  assert.throws(() => new TransformState(Number.NaN, 0, 1, 0), TypeError)
})

test('transform equality compares valid values from independently evaluated module copies', async () => {
  const { TransformState: ForeignState } = await import('../src/TransformState.js?independent')
  const own = new TransformState(2, -3, 1.5, 45)
  const foreign = new ForeignState(2, -3, 1.5, 45)
  assert.equal(own.equals(foreign), true)
  assert.equal(foreign.equals(own), true)
  for (const coordinates of [[3, -3, 1.5, 45], [2, 0, 1.5, 45], [2, -3, 2, 45], [2, -3, 1.5, 46]]) {
    assert.equal(own.equals(new ForeignState(...coordinates)), false)
    assert.equal(foreign.equals(new TransformState(...coordinates)), false)
  }

  // Existing same-brand equality uses immutable stored values, even when a
  // subclass overrides a getter for another purpose.
  class DerivedState extends TransformState {
    get x() { return 100 }
  }
  const derived = new DerivedState(2, -3, 1.5, 45)
  assert.equal(own.equals(derived), true)
  assert.equal(derived.equals(own), true)
  assert.equal(own.equals(new DerivedState(3, -3, 1.5, 45)), false)
})
