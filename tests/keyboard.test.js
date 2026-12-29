import test from 'node:test'
import assert from 'node:assert/strict'
import { KeyboardHandler, TransformState } from '../src/index.js'

test('keyboard zoom stays centered, respects its limits and releases the previous viewport', () => {
    const keyboard = new KeyboardHandler({ zoomStep: 0.5, panStep: 4, rotateStep: 30 })
    const first = new EventTarget()
    const second = new EventTarget()
    let transform = { x: 0, y: 0, scale: 1, rotation: 0 }
    const context = {
        viewportElement: first,
        viewportSize: { width: 200, height: 100 },
        limits: { minScale: 1, maxScale: 1.5, allowRotation: true },
        getTransform: () => transform,
        setTransform: next => { transform = next },
    }
    const press = (target, key) => {
        const event = Object.assign(new Event('keydown', { cancelable: true }), { key })
        target.dispatchEvent(event)
        return event.defaultPrevented
    }
    keyboard.attach(context)
    assert.equal(press(first, '+'), true)
    assert.deepEqual(transform, { x: -50, y: -25, scale: 1.5, rotation: 0 })
    press(first, '=')
    assert.equal(transform.scale, 1.5)
    press(first, '-')
    assert.deepEqual(transform, { x: 0, y: 0, scale: 1, rotation: 0 })
    keyboard.attach({ ...context, viewportElement: second })
    assert.equal(press(first, 'ArrowRight'), false)
    press(second, 'ArrowRight')
    press(second, 'ArrowUp')
    press(second, 'R')
    assert.deepEqual(transform, { x: 4, y: -4, scale: 1, rotation: -30 })
    press(second, 'ArrowLeft')
    press(second, 'ArrowDown')
    press(second, 'r')
    assert.deepEqual(transform, { x: 0, y: 0, scale: 1, rotation: 0 })
    context.limits.allowRotation = false
    assert.equal(press(second, 'r'), false)
    assert.equal(press(second, 'Enter'), false)
    keyboard.enabled = false
    assert.equal(press(second, '+'), false)
    keyboard.enabled = true
    keyboard.detach()
    assert.equal(press(second, 'ArrowDown'), false)
})

test('shortcuts, composition and canceled keys leave the crop unchanged', () => {
    const keyboard = new KeyboardHandler()
    const viewportElement = new EventTarget()
    const updates = []
    keyboard.attach({
        viewportElement,
        viewportSize: { width: 200, height: 100 },
        limits: { minScale: 1, maxScale: 2, allowRotation: true },
        getTransform: () => ({ x: 0, y: 0, scale: 1, rotation: 0 }),
        setTransform: next => updates.push(next),
    })
    for (const flags of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
        for (const key of ['r', 'ArrowLeft', 'ArrowDown', '+', '-']) {
            const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ...flags })
            viewportElement.dispatchEvent(event)
            assert.equal(event.defaultPrevented, false)
        }
    }
    const handled = Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowRight' })
    handled.preventDefault()
    viewportElement.dispatchEvent(handled)
    assert.deepEqual(updates, [])
    keyboard.detach()
})

test('embedded controls keep their own text and navigation keys, including in shadow DOM', async t => {
    const { JSDOM } = await import('jsdom')
    const { window } = new JSDOM('<main><input><div contenteditable="true"><span></span></div><div id="host"></div></main>')
    const viewportElement = window.document.querySelector('main')
    const shadow = viewportElement.querySelector('#host').attachShadow({ mode: 'open' })
    shadow.innerHTML = '<textarea></textarea>'
    const keyboard = new KeyboardHandler()
    const updates = []
    keyboard.attach({
        viewportElement,
        limits: { allowRotation: true },
        getTransform: () => ({ x: 0, y: 0, scale: 1, rotation: 0 }),
        setTransform: next => updates.push(next),
    })
    t.after(() => { keyboard.detach(); window.close() })
    const press = (target, key) => target.dispatchEvent(new window.KeyboardEvent('keydown', {
        key, bubbles: true, cancelable: true, composed: true,
    }))
    for (const field of [viewportElement.querySelector('input'), viewportElement.querySelector('span'), shadow.firstChild]) {
        assert.equal(press(field, 'r'), true)
        assert.equal(press(field, 'ArrowLeft'), true)
    }
    assert.deepEqual(updates, [])
    assert.equal(press(viewportElement, 'r'), false)
    assert.equal(updates[0].rotation, 15)
})

test('keyboard edits preserve all fields of a TransformState returned by a custom context', t => {
    const keyboard = new KeyboardHandler()
    const viewportElement = new EventTarget()
    const updates = []
    keyboard.attach({
        viewportElement,
        viewportSize: { width: 200, height: 100 },
        limits: { minScale: 1, maxScale: 3, allowRotation: true },
        getTransform: () => new TransformState(10, 20, 2, 90),
        setTransform: next => updates.push(next),
    })
    t.after(() => keyboard.detach())
    for (const key of ['ArrowRight', 'r', '+']) {
        viewportElement.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key }))
    }
    assert.deepEqual(updates, [
        { x: 20, y: 20, scale: 2, rotation: 90 },
        { x: 10, y: 20, scale: 2, rotation: 105 },
        { x: 5.5, y: 18.5, scale: 2.1, rotation: 90 },
    ])
})
