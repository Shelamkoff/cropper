import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { DragHandler, KeyboardHandler, PinchZoomHandler, TransformState, WheelZoomHandler } from '../src/index.js'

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

test('disabling a handler cancels the gesture and cannot revive it on re-enable', t => {
    const { window } = new JSDOM('<main></main>')
    const viewport = window.document.querySelector('main')
    const capture = new Set()
    viewport.setPointerCapture = id => capture.add(id)
    viewport.hasPointerCapture = id => capture.has(id)
    viewport.releasePointerCapture = id => capture.delete(id)
    const changes = []
    const context = {
        viewportElement: viewport, limits: { minScale: 0.5, maxScale: 2 },
        getTransform: () => ({ x: 0, y: 0, scale: 1, rotation: 0 }),
        setTransform: value => changes.push(value),
    }
    const drag = new DragHandler()
    const pinch = new PinchZoomHandler()
    drag.attach(context)
    pinch.attach(context)
    t.after(() => { drag.detach(); pinch.detach(); window.close() })
    const send = (type, data) => {
        const event = new window.Event(type, { cancelable: true })
        viewport.dispatchEvent(Object.assign(event, data))
        return event.defaultPrevented
    }
    const pointer = { pointerId: 7, button: 0, clientX: 10, clientY: 10 }
    const fingers = x => ({ touches: [pointer, { clientX: x, clientY: 10 }] })
    assert.ok(send('pointerdown', pointer))
    drag.enabled = false
    assert.equal(capture.size, 0)
    drag.enabled = true
    send('pointermove', { ...pointer, clientX: 20 })
    assert.equal(changes.length, 0)
    assert.ok(send('touchstart', fingers(20)))
    pinch.enabled = false
    assert.equal(send('touchmove', fingers(25)), false)
    pinch.enabled = true
    assert.equal(send('touchmove', fingers(30)), false)
    assert.equal(changes.length, 0)
    assert.ok(send('touchstart', fingers(20)))
    send('touchmove', fingers(30))
    assert.equal(changes[0].scale, 2)
})

test('canceled gestures and failed pointer capture leave the viewport ready for a new drag', t => {
    const { window } = new JSDOM('<main></main>')
    const viewport = window.document.querySelector('main')
    const changes = []
    const context = {
        viewportElement: viewport, limits: { minScale: 0.5, maxScale: 2 },
        getTransform: () => ({ x: 0, y: 0, scale: 1, rotation: 0 }),
        setTransform: value => changes.push(value),
    }
    const drag = new DragHandler()
    const wheel = new WheelZoomHandler()
    drag.attach(context)
    wheel.attach(context)
    t.after(() => { drag.detach(); wheel.detach(); window.close() })
    const send = (type, id, canceled = false) => {
        const event = new window.Event(type, { cancelable: true })
        if (canceled) event.preventDefault()
        viewport.dispatchEvent(Object.assign(event, {
            pointerId: id, button: 0, clientX: type === 'pointermove' ? 20 : 10,
            clientY: 10, deltaY: 100,
        }))
        return event.defaultPrevented
    }
    const captures = []
    viewport.setPointerCapture = id => {
        captures.push(id)
        if (id === 2) throw new window.DOMException('Pointer expired', 'NotFoundError')
    }
    send('wheel', 1, true)
    send('pointerdown', 1, true)
    send('pointermove', 1)
    send('pointerup', 1)
    assert.equal(send('pointerdown', 2), false)
    send('pointermove', 2)
    assert.equal(send('pointerdown', 3), true)
    send('pointermove', 3)
    assert.deepEqual(captures, [2, 3])
    assert.deepEqual(changes, [{ x: 10, y: 0, scale: 1, rotation: 0 }])
})

for (const gesture of ['drag', 'wheel', 'pinch']) for (const bordered of [false, true]) {
    test(gesture + ' uses local crop coordinates inside a non-uniformly scaled' + (bordered ? ' bordered' : '') + ' container', t => {
        const { window } = new JSDOM('<main></main>')
        const viewport = window.document.querySelector('main')
        if (bordered) {
            viewport.style.border = 'solid transparent'
            viewport.style.borderWidth = '6px 8px 10px 12px'
        }
        viewport.getBoundingClientRect = () => new window.DOMRect(30, 50, bordered ? 440 : 400, bordered ? 58 : 50)
        viewport.setPointerCapture = () => {}
        const handler = gesture === 'drag' ? new DragHandler()
            : gesture === 'wheel' ? new WheelZoomHandler({ zoomFactor: 0.5 }) : new PinchZoomHandler()
        let transform = { x: 0, y: 0, scale: 1, rotation: 0 }
        handler.attach({
            viewportElement: viewport, viewportSize: { width: 200, height: 100 },
            getTransform: () => transform, setTransform: value => { transform = value },
            limits: { minScale: 0.25, maxScale: 4 },
        })
        t.after(() => { handler.detach(); window.close() })
        const point = (x, y) => ({ clientX: 30 + (x + (bordered ? 12 : 0)) * 2, clientY: 50 + (y + (bordered ? 6 : 0)) / 2 })
        const send = (type, options) => viewport.dispatchEvent(Object.assign(
            new window.Event(type, { cancelable: true }), options))
        if (gesture === 'drag') {
            send('pointerdown', { button: 0, pointerId: 1, ...point(80, 40) })
            send('pointermove', { pointerId: 1, ...point(100, 50) })
            assert.deepEqual(transform, { x: 20, y: 10, scale: 1, rotation: 0 })
        } else {
            if (gesture === 'wheel') {
                send('wheel', { deltaY: -10, ...point(80, 40) })
            } else {
                // Both segments are centred at (80,40). The fingers turn
                // through 90 degrees while the logical distance grows 40 -> 60.
                send('touchstart', { touches: [point(60, 40), point(100, 40)] })
                send('touchmove', { touches: [point(80, 10), point(80, 70)] })
            }
            assert.deepEqual(transform, { x: -40, y: -20, scale: 1.5, rotation: 0 })
        }
    })
}

function pinchFixture(t, initial = { x: 0, y: 0, scale: 1, rotation: 0 }) {
    const { window } = new JSDOM('<main><span></span></main><aside></aside>')
    const viewport = window.document.querySelector('main')
    const pinch = new PinchZoomHandler()
    const changes = []
    pinch.attach({
        viewportElement: viewport, limits: { minScale: 0.5, maxScale: 4 },
        getTransform: () => changes.at(-1) ?? initial,
        setTransform: value => changes.push(value),
    })
    t.after(() => { pinch.detach(); window.close() })
    const send = (type, touches, consumed = false) => {
        const event = new window.Event(type, { cancelable: true })
        if (consumed) event.preventDefault()
        viewport.dispatchEvent(Object.assign(event, { touches }))
        return event.defaultPrevented
    }
    const contact = (selector, clientX) => ({ target: window.document.querySelector(selector), clientX, clientY: 0 })
    return { send, changes, contact }
}

test('a contact outside the viewport cannot initiate or extend a pinch', t => {
    const { send, changes, contact } = pinchFixture(t)
    const outside = contact('aside', 90)
    const first = contact('span', 0)
    assert.equal(send('touchstart', [outside, first]), false)
    assert.ok(send('touchstart', [outside, first, contact('main', 10)]))
    send('touchmove', [outside, first, contact('main', 20)])
    assert.deepEqual(changes, [{ x: 0, y: 0, scale: 2, rotation: 0 }])
    send('touchend', [outside, first])
    assert.equal(send('touchmove', [outside, contact('span', 5)]), false)
    assert.equal(changes.length, 1)
})

test('pinch respects touch starts and moves already consumed by a host gesture', t => {
    const { send, changes, contact } = pinchFixture(t)
    const pair = gap => [contact('main', 0), contact('main', gap)]
    send('touchstart', pair(10), true)
    send('touchmove', pair(20))
    send('touchstart', pair(10))
    send('touchmove', pair(30), true)
    assert.equal(changes.length, 0)
    send('touchmove', pair(20))
    assert.equal(changes[0].scale, 2)
})

test('reordering three contacts does not replace the fingers controlling a pinch', t => {
    const { send, changes, contact } = pinchFixture(t)
    const finger = (identifier, x) => ({ ...contact('main', x), identifier })
    const left = finger(0, 0), right = finger(4, 10), extra = finger(2, 80)
    send('touchstart', [left, right])
    send('touchstart', [extra, right, left])
    send('touchmove', [right, left, finger(2, 100)])
    assert.deepEqual(changes.at(-1), { x: 0, y: 0, scale: 1, rotation: 0 })
    send('touchmove', [extra, left, finger(4, 20)])
    assert.deepEqual(changes.at(-1), { x: 0, y: 0, scale: 2, rotation: 0 })
    send('touchend', [extra, left])
    send('touchmove', [left, finger(2, 120)])
    assert.equal(changes.at(-1).scale, 3)
})

test('a live drag continues from the cursor-anchored transform after wheel zoom', t => {
    const { window } = new JSDOM('<main></main>')
    const viewport = window.document.querySelector('main')
    viewport.setPointerCapture = () => {}
    let transform = { x: 10, y: 20, scale: 1, rotation: 0 }
    const ctx = {
        viewportElement: viewport, limits: { minScale: 0.5, maxScale: 3 },
        getTransform: () => transform, setTransform: value => { transform = value },
    }
    const drag = new DragHandler()
    const wheel = new WheelZoomHandler({ zoomFactor: 0.5 })
    t.after(() => { drag.detach(); wheel.detach(); window.close() })
    drag.attach(ctx)
    wheel.attach(ctx)
    const send = (type, x, y) => viewport.dispatchEvent(Object.assign(new window.Event(type, { cancelable: true }), {
        pointerId: 7, button: 0, clientX: x, clientY: y, deltaY: -10,
    }))
    send('pointerdown', 50, 60)
    send('pointermove', 60, 70)
    send('wheel', 60, 70)
    assert.deepEqual(transform, { x: 0, y: 10, scale: 1.5, rotation: 0 })
    send('pointermove', 65, 66)
    assert.deepEqual(transform, { x: 5, y: 6, scale: 1.5, rotation: 0 })
})

test('pinching continues from an externally changed scale and offset', t => {
    const { send, changes, contact } = pinchFixture(t)
    const pair = x => [contact('main', 0), contact('main', x)]
    send('touchstart', pair(20))
    send('touchmove', pair(40))
    assert.equal(changes.at(-1).scale, 2)
    const external = { x: -10, y: 20, scale: 2.5, rotation: 90 }
    changes.push(external)
    send('touchmove', pair(40))
    assert.deepEqual(changes.at(-1), external)
    send('touchmove', pair(60))
    assert.deepEqual(changes.at(-1), { x: -15, y: 30, scale: 3.75, rotation: 90 })
})

test('pinch snapshots support transforms exposed through prototype getters', t => {
    const { send, changes, contact } = pinchFixture(t, new TransformState(2, 4, 1, 90))
    const pair = x => [contact('main', 0), contact('main', x)]
    send('touchstart', pair(20))
    send('touchmove', pair(40))
    assert.deepEqual(changes.at(-1), { x: 4, y: 8, scale: 2, rotation: 90 })
})

test('a silently refused pointer capture cannot strand a drag or pan on hover', t => {
    const { window } = new JSDOM('<main></main>')
    const viewport = window.document.querySelector('main')
    viewport.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 200)
    let captured = null
    viewport.setPointerCapture = id => { if (id === 2) captured = id }
    viewport.hasPointerCapture = id => captured === id
    viewport.releasePointerCapture = () => { captured = null }
    const drag = new DragHandler()
    const updates = []
    drag.attach({
        viewportElement: viewport,
        getTransform: () => ({ x: 0, y: 0, scale: 1, rotation: 0 }),
        setTransform: value => updates.push(value),
    })
    t.after(() => { drag.detach(); window.close() })
    const send = (type, pointerId, clientX) => viewport.dispatchEvent(Object.assign(
        new window.MouseEvent(type, { clientX, cancelable: true }), { pointerId },
    ))
    send('pointerdown', 1, 10)
    // Without capture the release goes to a sibling, outside the viewport.
    window.document.body.dispatchEvent(Object.assign(
        new window.MouseEvent('pointerup', { bubbles: true }), { pointerId: 1 },
    ))
    send('pointermove', 1, 50)
    assert.deepEqual(updates, [])
    send('pointerdown', 2, 20)
    send('pointermove', 2, 25)
    assert.deepEqual(updates, [{ x: 5, y: 0, scale: 1, rotation: 0 }])
})

for (const pointerType of ['mouse', 'pen']) {
    test(`releasing the primary ${pointerType} button during a chord stops panning before pointerup`, t => {
        const { window } = new JSDOM('<main></main>')
        const viewport = window.document.querySelector('main')
        viewport.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 200)
        let captured = false
        viewport.setPointerCapture = () => { captured = true }
        viewport.hasPointerCapture = () => captured
        viewport.releasePointerCapture = () => { captured = false }
        const drag = new DragHandler()
        const updates = []
        drag.attach({
            viewportElement: viewport,
            getTransform: () => ({ x: 0, y: 0, scale: 1, rotation: 0 }),
            setTransform: value => updates.push(value.x),
        })
        t.after(() => { drag.detach(); window.close() })
        const send = (type, buttons, clientX) => viewport.dispatchEvent(Object.assign(
            new window.MouseEvent(type, { buttons, clientX, cancelable: true }),
            { pointerId: 7, pointerType },
        ))
        send('pointerdown', 1, 10)
        send('pointermove', 3, 15)
        send('pointermove', 2, 20)
        send('pointermove', 2, 30)
        assert.deepEqual(updates, [5])
        assert.equal(captured, false)
        send('pointerdown', 1, 40)
        send('pointermove', 1, 50)
        assert.deepEqual(updates, [5, 10])
    })
}

test('disabling drag inside capture setup cancels a late capture without taking the press', t => {
    const { window } = new JSDOM('<main></main>')
    const viewport = window.document.querySelector('main')
    const drag = new DragHandler()
    const captures = new Set()
    viewport.setPointerCapture = id => {
        drag.enabled = false
        captures.add(id)
    }
    viewport.hasPointerCapture = id => captures.has(id)
    viewport.releasePointerCapture = id => captures.delete(id)
    drag.attach({ viewportElement: viewport })
    t.after(() => { drag.detach(); window.close() })
    const down = Object.assign(new window.MouseEvent('pointerdown', { buttons: 1, cancelable: true }),
        { pointerId: 7, pointerType: 'mouse' })
    viewport.dispatchEvent(down)
    assert.equal(captures.size, 0)
    assert.equal(down.defaultPrevented, false)
})

test('a pointer move cannot write through a context replaced while reading the transform', t => {
    const { window } = new JSDOM('<main></main>')
    const viewport = window.document.querySelector('main')
    viewport.setPointerCapture = () => {}
    const drag = new DragHandler()
    const updates = []
    const replacement = {
        viewportElement: viewport,
        getTransform: () => ({ x: 100, y: 0, scale: 1, rotation: 0 }),
        setTransform: value => updates.push(value.x),
    }
    drag.attach({
        ...replacement,
        getTransform() {
            drag.attach(replacement)
            return { x: 0, y: 0, scale: 1, rotation: 0 }
        },
    })
    t.after(() => { drag.detach(); window.close() })
    const send = (type, clientX) => viewport.dispatchEvent(Object.assign(
        new window.MouseEvent(type, { buttons: 1, clientX }),
        { pointerId: 7, pointerType: 'mouse' },
    ))
    send('pointerdown', 5)
    send('pointermove', 10)
    assert.deepEqual(updates, [])
    send('pointerdown', 20)
    send('pointermove', 30)
    assert.deepEqual(updates, [110])
})

test('detach ignores a new press dispatched synchronously during capture release', t => {
    const { window } = new JSDOM('<main></main>')
    const viewport = window.document.querySelector('main')
    const captures = new Set()
    const press = pointerId => viewport.dispatchEvent(Object.assign(
        new window.MouseEvent('pointerdown', { buttons: 1, cancelable: true }),
        { pointerId, pointerType: 'mouse' },
    ))
    viewport.setPointerCapture = id => captures.add(id)
    viewport.hasPointerCapture = id => captures.has(id)
    viewport.releasePointerCapture = id => {
        captures.delete(id)
        if (id === 1) press(2)
    }
    const drag = new DragHandler()
    t.after(() => { drag.detach(); window.close() })
    drag.attach({ viewportElement: viewport })
    press(1)
    assert.ok(captures.has(1))
    drag.detach()
    assert.equal(captures.size, 0)
    drag.attach({ viewportElement: viewport })
    press(3)
    assert.ok(captures.has(3))
})

for (const Handler of [KeyboardHandler, WheelZoomHandler, PinchZoomHandler]) {
    for (const reuse of [false, true]) {
        test(`${Handler.name} discards a gesture on reattach with a ${reuse ? 'reused' : 'new'} context`, t => {
            const { window } = new JSDOM('<main></main>')
            const viewport = window.document.querySelector('main')
            const handler = new Handler()
            t.after(() => { handler.detach(); window.close() })
            const updates = []
            const replacement = {
                viewportElement: viewport, viewportSize: { width: 200, height: 100 },
                limits: { minScale: 0.5, maxScale: 4, allowRotation: true },
                getTransform: () => new TransformState(100, 0, 1, 0),
                setTransform: value => updates.push(value),
            }
            let replace = false
            const original = {
                ...replacement,
                getTransform() {
                    if (replace) {
                        original.getTransform = replacement.getTransform
                        handler.attach(reuse ? original : replacement)
                    }
                    return new TransformState()
                },
            }
            handler.attach(original)
            const touch = (type, x) => viewport.dispatchEvent(Object.assign(new window.Event(type, { cancelable: true }), {
                touches: [{ clientX: 0, clientY: 0 }, { clientX: x, clientY: 0 }],
            }))
            const edit = () => {
                if (Handler === KeyboardHandler) viewport.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }))
                if (Handler === WheelZoomHandler) viewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: -10 }))
                if (Handler === PinchZoomHandler) touch('touchmove', 60)
            }
            touch('touchstart', 30)
            replace = true
            edit()
            assert.deepEqual(updates, [])
            touch('touchstart', 30)
            edit()
            assert.equal(updates.length, 1)
            assert.ok(updates[0].x > 100)
        })
    }
}

test('drag leaves custom native and ARIA controls in the viewport in charge of their presses', t => {
    const { window } = new JSDOM('<main><div id="mask"></div></main>')
    const viewport = window.document.querySelector('main')
    const mask = viewport.querySelector('#mask')
    const controls = [
        '<button><span>Action</span></button>',
        '<input type="text">', '<input type="range">', '<textarea></textarea>',
        '<select><option>Choice</option></select>', '<label><span>Label</span></label>',
        '<audio controls></audio>', '<video controls></video>',
        '<a href="#target"><span>Link</span></a>', '<summary>More</summary>',
        '<div contenteditable="true"><span>Text</span></div>',
        '<div role="button"><span>Custom</span></div>',
        '<div role="slider"><span>Thumb</span></div>',
        '<div role="textbox"><span>Value</span></div>',
    ]
    const captures = new Set(), changes = []
    let transform = { x: 0, y: 0, scale: 1, rotation: 0 }
    viewport.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 200)
    viewport.setPointerCapture = id => captures.add(id)
    viewport.hasPointerCapture = id => captures.has(id)
    viewport.releasePointerCapture = id => captures.delete(id)
    const drag = new DragHandler()
    drag.attach({
        viewportElement: viewport, viewportSize: { width: 200, height: 200 },
        getTransform: () => transform, setTransform: value => { transform = value; changes.push(value) },
    })
    t.after(() => { drag.detach(); window.close() })
    const send = (target, type, id, x) => {
        const event = new window.Event(type, { bubbles: true, composed: true, cancelable: true })
        Object.assign(event, { pointerType: 'mouse', pointerId: id, isPrimary: true,
            button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: 10 })
        target.dispatchEvent(event)
        return event.defaultPrevented
    }
    for (const shadow of [false, true]) {
        const host = mask.appendChild(window.document.createElement('div'))
        const parent = shadow ? host.attachShadow({ mode: 'open' }) : host
        for (const html of controls) {
            parent.innerHTML = html
            const target = parent.querySelector('span') ?? parent.firstElementChild
            assert.equal(send(target, 'pointerdown', 1, 10), false, html + ' / ' + shadow)
            send(target, 'pointermove', 1, 70)
            send(target, 'pointerup', 1, 70)
            assert.equal(captures.size, 0)
            assert.deepEqual(changes, [])
        }
        host.remove()
    }
    const decorative = mask.appendChild(window.document.createElement('span'))
    assert.equal(send(decorative, 'pointerdown', 2, 10), true)
    assert.equal(captures.has(2), true)
    send(decorative, 'pointermove', 2, 40)
    send(decorative, 'pointerup', 2, 40)
    assert.deepEqual(changes, [{ x: 30, y: 0, scale: 1, rotation: 0 }])
    assert.equal(captures.size, 0)
    const decorativeVideo = mask.appendChild(window.document.createElement('video'))
    assert.equal(send(decorativeVideo, 'pointerdown', 3, 10), true)
    send(decorativeVideo, 'pointermove', 3, 40)
    send(decorativeVideo, 'pointerup', 3, 40)
    assert.equal(transform.x, 60)
    assert.equal(captures.size, 0)
})

test('wheel leaves native scroll and adjustment controls in charge of their own input', t => {
    const { window } = new JSDOM('<main><div id="mask"></div></main>')
    const viewport = window.document.querySelector('main')
    const mask = viewport.querySelector('#mask')
    const updates = []
    let transform = { x: 0, y: 0, scale: 1, rotation: 0 }
    viewport.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 200)
    const wheel = new WheelZoomHandler()
    wheel.attach({
        viewportElement: viewport, viewportSize: { width: 200, height: 200 },
        limits: { minScale: 0.2, maxScale: 10, allowRotation: true },
        getTransform: () => transform, setTransform: value => { transform = value; updates.push(value) },
    })
    t.after(() => { wheel.detach(); window.close() })
    const send = (target, deltaY = 90, deltaX = 0) => {
        const event = new window.WheelEvent('wheel', {
            bubbles: true, composed: true, cancelable: true, deltaY, deltaX,
            clientX: 50, clientY: 50,
        })
        target.dispatchEvent(event)
        return event.defaultPrevented
    }
    const controls = [
        '<textarea>Notes</textarea>', '<select><option>Choice</option></select>',
        '<input type="number">', '<input type="range">',
        '<div contenteditable="true"><span>Text</span></div>',
        '<div role="textbox"><span>Text</span></div>', '<div role="spinbutton"><span>Value</span></div>',
        '<div role="slider"><span>Thumb</span></div>', '<div role="listbox"><span>Choice</span></div>',
        '<div role="combobox"><span>Choice</span></div>', '<div role="scrollbar"><span>Thumb</span></div>',
    ]
    for (const shadow of [false, true]) {
        const host = mask.appendChild(window.document.createElement('div'))
        const parent = shadow ? host.attachShadow({ mode: 'open' }) : host
        for (const html of controls) {
            parent.innerHTML = html
            const target = parent.querySelector('span') ?? parent.firstElementChild
            assert.equal(send(target), false, html + ' / ' + shadow)
            assert.deepEqual(updates, [])
        }
        host.remove()
    }
    const decorative = mask.appendChild(window.document.createElement('span'))
    assert.equal(send(decorative, 0, 90), false)
    assert.equal(send(decorative, -90), true)
    assert.deepEqual(updates, [{ x: -4, y: -4, scale: 1.08, rotation: 0 }])
    const button = mask.appendChild(window.document.createElement('button'))
    assert.equal(send(button, 90), true, 'a button does not itself own vertical wheel input')
    assert.equal(updates.length, 2)
})

test('a consumed active drag move advances only its physical point and a consumed release still ends it', t => {
    const { window } = new JSDOM('<main></main>')
    const viewport = window.document.querySelector('main')
    viewport.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 200)
    let captured = false, reads = 0
    viewport.setPointerCapture = () => { captured = true }
    viewport.hasPointerCapture = () => captured
    viewport.releasePointerCapture = () => { captured = false }
    let transform = { x: 0, y: 0, scale: 1, rotation: 0 }
    const updates = []
    const drag = new DragHandler()
    drag.attach({
        viewportElement: viewport, viewportSize: { width: 200, height: 200 },
        getTransform: () => { reads++; return transform },
        setTransform: value => { transform = value; updates.push(value) },
    })
    t.after(() => { drag.detach(); window.close() })
    const send = (type, x, y, buttons, consumed = false) => {
        const event = Object.assign(new window.MouseEvent(type, {
            clientX: x, clientY: y, buttons, bubbles: true, cancelable: true,
        }), { pointerType: 'mouse', pointerId: 7 })
        if (consumed) event.preventDefault()
        viewport.dispatchEvent(event)
    }
    send('pointerdown', 10, 10, 1)
    send('pointermove', 30, 20, 1)
    assert.deepEqual(transform, { x: 20, y: 10, scale: 1, rotation: 0 })
    send('pointermove', 70, 40, 1, true)
    send('pointermove', 80, 50, 1, true)
    assert.equal(captured, true)
    assert.equal(reads, 1, 'Consumed movement does not read or write crop state')
    assert.equal(updates.length, 1)
    transform = { x: 100, y: 80, scale: 2, rotation: 90 }
    send('pointermove', 90, 55, 1)
    assert.deepEqual(transform, { x: 110, y: 85, scale: 2, rotation: 90 })
    send('pointerup', 90, 55, 0, true)
    assert.equal(captured, false)
    send('pointermove', 100, 65, 0)
    assert.equal(updates.length, 2)
    send('pointerdown', 120, 80, 1)
    send('pointermove', 130, 90, 3)
    assert.equal(captured, true)
    send('pointermove', 140, 100, 2, true) // Primary released during a chord.
    assert.equal(captured, false)
    send('pointermove', 150, 110, 2)
    assert.equal(updates.length, 3)
    send('pointerdown', 160, 120, 1)
    send('pointermove', 165, 125, 1)
    assert.deepEqual(transform, { x: 125, y: 100, scale: 2, rotation: 90 })
    assert.equal(updates.length, 4)
})

test('pinch admits only contacts in its viewport or its own assigned slots', t => {
    for (const mode of ['open', 'closed']) {
        const { window } = new JSDOM('<div id="host"><div slot="inside"><span></span></div><div slot="outside"></div></div>')
        const host = window.document.querySelector('#host')
        const root = host.attachShadow({ mode })
        root.innerHTML = '<main><slot name="inside"></slot><div></div></main><slot name="outside"></slot>'
        const viewport = root.querySelector('main')
        const assigned = host.querySelector('span')
        const light = viewport.querySelector('div')
        const outside = host.querySelector('[slot=outside]')
        assert.equal(viewport.contains(assigned), false)
        assert.equal(viewport.contains(outside), false)
        viewport.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 200)
        let transform = { x: 0, y: 0, scale: 1, rotation: 0 }
        const pinch = new PinchZoomHandler()
        pinch.attach({
            viewportElement: viewport, viewportSize: { width: 200, height: 200 },
            limits: { minScale: .5, maxScale: 4, allowRotation: false },
            getTransform: () => transform, setTransform: value => { transform = value },
        })
        t.after(() => { pinch.detach(); window.close() })
        const point = (identifier, clientX, target) => ({ identifier, clientX, clientY: 100, target })
        const send = (type, touches, consumed = false) => {
            const event = new window.Event(type, { cancelable: true })
            if (consumed) event.preventDefault()
            viewport.dispatchEvent(Object.assign(event, { touches }))
            return event.defaultPrevented
        }
        assert.equal(send('touchstart', [point(1, 50, assigned), point(3, 300, outside)]), false)
        assert.equal(send('touchmove', [point(1, 40, assigned), point(3, 320, outside)]), false)
        assert.equal(transform.scale, 1)
        send('touchend', [])
        assert.equal(send('touchstart', [point(1, 50, assigned), point(2, 150, light), point(3, 300, outside)]), true)
        send('touchmove', [point(3, 500, outside), point(2, 170, light), point(1, 30, assigned)], true)
        assert.equal(transform.scale, 1)
        assert.equal(send('touchmove', [point(3, 20, outside), point(2, 160, light), point(1, 40, assigned)]), true)
        assert.ok(Math.abs(transform.scale - 1.2) < 1e-10)
        assert.ok(Math.abs(transform.x + 20) < 1e-10)
        assert.ok(Math.abs(transform.y + 20) < 1e-10)
        const left = point(1, 40, assigned), right = point(2, 160, light)
        send('touchstart', [left, right, point(4, 80, assigned)])
        send('touchmove', [point(4, 100, assigned), right, left])
        assert.ok(Math.abs(transform.scale - 1.2) < 1e-10)
        send('touchend', [point(4, 100, assigned), left])
        send('touchmove', [left, point(4, 130, assigned)])
        assert.ok(Math.abs(transform.scale - 1.8) < 1e-10)
    }
})
