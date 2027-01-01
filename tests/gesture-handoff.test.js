import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { DragHandler, PinchZoomHandler } from '../src/index.js'

function gestures(t) {
    const { window } = new JSDOM('<main></main>')
    const viewport = window.document.querySelector('main')
    viewport.getBoundingClientRect = () => new window.DOMRect(10, 20, 200, 200)
    const capture = new Set()
    viewport.setPointerCapture = id => capture.add(id)
    viewport.hasPointerCapture = id => capture.has(id)
    viewport.releasePointerCapture = id => capture.delete(id)
    const transforms = [{ x: 10, y: 20, scale: 1, rotation: 90 }]
    const context = {
        viewportElement: viewport, limits: { minScale: 0.5, maxScale: 2 },
        getTransform: () => transforms.at(-1), setTransform: value => transforms.push(value),
    }
    const drag = new DragHandler()
    const pinch = new PinchZoomHandler()
    t.after(() => { drag.detach(); pinch.detach(); window.close() })
    drag.attach(context)
    pinch.attach(context)
    const send = (type, options) => {
        const event = new window.Event(type, { cancelable: true })
        Object.assign(event, options)
        viewport.dispatchEvent(event)
        return event.defaultPrevented
    }
    const point = (clientX, clientY) => ({ clientX, clientY })
    const first = { button: 0, pointerType: 'touch', pointerId: 1, isPrimary: true }
    return { viewport, drag, pinch, send, first, point, transforms, capture }
}

test('a failed pointer capture does not block the next drag', t => {
    const { viewport, send, first, point, transforms } = gestures(t)
    const capture = viewport.setPointerCapture
    viewport.setPointerCapture = () => { throw new Error('pointer already lost') }
    assert.equal(send('pointerdown', { ...first, ...point(20, 20) }), false)
    send('pointermove', { ...first, ...point(40, 40) })
    assert.equal(transforms.length, 1)
    viewport.setPointerCapture = capture
    const next = { ...first, pointerId: 2 }
    assert.ok(send('pointerdown', { ...next, ...point(30, 30) }))
    send('pointermove', { ...next, ...point(35, 40) })
    assert.deepEqual(transforms.at(-1), { x: 15, y: 30, scale: 1, rotation: 90 })
})

test('drag detach removes listeners even if capture release fails', t => {
    const { viewport, drag, send, first, point, transforms } = gestures(t)
    assert.ok(send('pointerdown', { ...first, ...point(20, 20) }))
    viewport.releasePointerCapture = () => { throw new Error('release failed') }
    assert.doesNotThrow(() => drag.detach())
    send('pointermove', { ...first, ...point(45, 50) })
    assert.equal(send('pointerdown', { ...first, ...point(45, 50) }), false)
    assert.equal(transforms.length, 1)
})

test('disabling a gesture cancels its contacts until a new start', t => {
    const { drag, pinch, send, first, point, transforms, capture } = gestures(t)
    send('pointerdown', { ...first, ...point(20, 20) })
    drag.enabled = false
    assert.equal(capture.size, 0)
    drag.enabled = true
    send('pointermove', { ...first, ...point(50, 50) })
    assert.equal(transforms.length, 1)
    const start = { touches: [point(60, 120), point(100, 120)] }
    const moved = { touches: [point(40, 120), point(120, 120)] }
    assert.ok(send('touchstart', start))
    pinch.enabled = false
    assert.equal(send('touchmove', moved), false)
    pinch.enabled = true
    assert.equal(send('touchmove', moved), false)
    assert.equal(transforms.length, 1)
    assert.ok(send('touchstart', start))
    assert.ok(send('touchmove', moved))
    assert.equal(transforms.at(-1).scale, 2)
})

test('second contact hands drag to pinch, respecting the pivot and maximum scale', t => {
    const { drag, pinch, send, first, point, transforms, capture } = gestures(t)
    assert.ok(send('pointerdown', { ...first, ...point(85, 115) }))
    assert.ok(capture.has(1))
    send('pointermove', { ...first, ...point(90, 120) })
    assert.deepEqual(transforms.at(-1), { x: 15, y: 25, scale: 1, rotation: 90 })
    send('pointerdown', { ...first, isPrimary: false, pointerId: 2, ...point(130, 120) })
    assert.equal(capture.size, 0)
    assert.ok(send('touchstart', { touches: [point(90, 120), point(130, 120)] }))
    send('pointermove', { ...first, ...point(40, 130) })
    assert.equal(transforms.length, 2)
    assert.ok(send('touchmove', { touches: [point(40, 130), point(200, 130)] }))
    assert.deepEqual(transforms.at(-1), { x: -60, y: -40, scale: 2, rotation: 90 })
    send('touchcancel', { touches: [] })
    assert.equal(send('touchmove', { touches: [point(40, 130), point(140, 130)] }), false)
    send('pointerdown', { ...first, ...point(40, 130) })
    drag.detach()
    pinch.detach()
    assert.equal(capture.size, 0)
    send('pointermove', { ...first, ...point(0, 0) })
    assert.equal(transforms.length, 3)
})
