import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { Cropper, CropperDialog } from '../src/index.js'

function page(t) {
    const { window } = new JSDOM('<button>Choose photo</button><main></main><iframe></iframe>', { pretendToBeVisual: true })
    t.after(() => window.close())
    for (const name of ['HTMLElement', 'HTMLImageElement']) {
        const original = Object.getOwnPropertyDescriptor(globalThis, name)
        Object.defineProperty(globalThis, name, { value: window[name], configurable: true })
        t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name])
    }
    return window.document
}

test('cancelling an adopted overlay leaves Escape and focus with the original dialog stack', async t => {
    const doc = page(t)
    const trigger = doc.querySelector('button')
    trigger.focus()
    const first = new CropperDialog('first.png', { ownerDocument: doc }).open()
    t.after(() => first.destroy())
    await Promise.resolve()
    const top = new CropperDialog('next.png', { ownerDocument: doc }).open()
    t.after(() => top.destroy())
    await Promise.resolve()
    doc.querySelector('iframe').contentDocument.body.append(top.element)
    top.cancel()
    assert.equal(await top.result, null)
    assert.equal(top.element.isConnected, false)
    assert.ok(first.element.contains(doc.activeElement), 'focus returns to the original dialog')
    doc.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape' }))
    assert.equal(first.state, 'closed')
    assert.equal(await first.result, null)
    assert.equal(doc.activeElement, trigger)
})

test('opening an idle dialog registers Escape in the configured document even after adoption', async t => {
    const doc = page(t)
    const dialog = new CropperDialog('first.png', { ownerDocument: doc })
    t.after(() => dialog.destroy())
    doc.querySelector('iframe').contentDocument.adoptNode(dialog.element)
    dialog.open(doc.body)
    await Promise.resolve()
    assert.ok(dialog.element.contains(doc.activeElement))
    doc.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape' }))
    assert.equal(dialog.state, 'closed')
    assert.equal(await dialog.result, null)
})

// jsdom does not decode images or lay them out. Provide one decoded 2:1 image
// and use real DOM nodes, events and focus throughout the session.
function decodedImagePage(t) {
    const doc = page(t)
    const view = doc.defaultView
    const image = view.HTMLImageElement.prototype
    const width = Object.getOwnPropertyDescriptor(image, 'naturalWidth').get
    Object.defineProperties(image, {
        complete: { get: () => true },
        naturalWidth: { get() { width.call(this); return 400 } },
        naturalHeight: { get: () => 200 },
    })
    view.ResizeObserver = class { observe() {} disconnect() {} }
    return doc
}

async function mountCropper(t) {
    const doc = decodedImagePage(t)
    const host = doc.querySelector('main')
    const cropper = new Cropper({
        ownerDocument: doc, source: 'portrait.png', viewportSize: { width: 200, height: 200 },
        limits: { minScale: 0.5, maxScale: 3, allowRotation: true },
        shape: { type: 'rectangle', aspectRatio: 1 },
    })
    t.after(() => cropper.destroy())
    const ready = new Promise((resolve, reject) => {
        cropper.once('ready', resolve)
        cropper.once('error', ({ error }) => reject(error))
    })
    cropper.mount(host)
    const { imageSize } = await ready
    return { doc, host, cropper, imageSize }
}

test('destroy removes the crop even if resize observation cannot disconnect', async t => {
    const { doc, host, cropper } = await mountCropper(t)
    const failure = new Error('disconnect failed')
    doc.defaultView.ResizeObserver.prototype.disconnect = () => { throw failure }
    const log = t.mock.method(console, 'error', async () => { throw new Error('logging failed') })
    cropper.destroy()
    assert.equal(host.childElementCount, 0)
    assert.equal(log.mock.calls[0].arguments[1], failure)
})

test('failed setup cannot detach an earlier interaction twice during reentrant destruction', async t => {
    const doc = decodedImagePage(t)
    const calls = []
    const cropper = new Cropper({
        ownerDocument: doc, source: 'portrait.png', viewportSize: 64, interactions: [],
        customInteractions: [
            { enabled: true, attach() {}, detach() { calls.push('first'); cropper.destroy() } },
            { enabled: true, attach() { throw new Error('setup failed') }, detach() { calls.push('second') } },
        ],
    })
    t.after(() => cropper.destroy())
    const host = doc.querySelector('main')
    cropper.mount(host)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, ['second', 'first'])
    assert.equal(host.childElementCount, 0)
})

test('mount, change, reset and dispose keep the author transform isolated', async t => {
    const { doc, host, cropper, imageSize } = await mountCropper(t)
    assert.deepEqual(imageSize, { width: 400, height: 200 })
    assert.equal(cropper.element.parentNode, host)
    const baseline = { x: 0, y: 50, scale: 1, rotation: 0 }
    assert.deepEqual(cropper.getTransform(), baseline)
    const edits = []
    cropper.on('change', ({ transform }) => edits.push(transform))
    cropper.setTransform({ x: 25, scale: 5, rotation: 90 })
    assert.deepEqual(edits, [{ ...baseline, x: 25, scale: 3, rotation: 90 }])
    edits[0].x = -500
    assert.equal(cropper.getTransform().x, 25)
    cropper.reset()
    cropper.reset()
    assert.deepEqual(edits.slice(1), [baseline])
    assert.throws(() => cropper.mount(doc.querySelector('iframe').contentDocument.body), TypeError)
    assert.equal(cropper.element.parentNode, host)
    cropper.destroy()
    assert.equal(host.childElementCount, 0)
    assert.equal(cropper.ready, false)
    assert.throws(() => cropper.setTransform({ x: 1 }), /destroyed/)
})

function press(target, key, cancelled = false) {
    const doc = target.ownerDocument
    if (cancelled) {
        doc.addEventListener('keydown', event => event.preventDefault(), { once: true, capture: true })
    }
    target.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', {
        key, bubbles: true, cancelable: true,
    }))
}

test('cancelled navigation and rotation keys preserve the crop', async t => {
    const { cropper } = await mountCropper(t)
    const viewport = cropper.element
    const before = cropper.getTransform()
    for (const key of ['ArrowRight', '+', 'r']) press(viewport, key, true)
    assert.deepEqual(cropper.getTransform(), before)
    press(viewport, 'ArrowRight')
    assert.equal(cropper.getTransform().x, before.x + 10)
})

test('cancelled Tab and Escape preserve the active crop dialog and its focus', async t => {
    const doc = decodedImagePage(t)
    const dialog = new CropperDialog('portrait.png', { ownerDocument: doc }).open()
    t.after(() => dialog.destroy())
    await new Promise(resolve => setImmediate(resolve))
    const last = dialog.element.querySelector('.oe-cropper-btn--confirm')
    last.focus()
    press(last, 'Escape', true)
    assert.equal(dialog.state, 'open')
    press(last, 'Tab', true)
    assert.equal(doc.activeElement, last)
    press(last, 'Tab')
    assert.equal(doc.activeElement, dialog.element.querySelector('.oe-cropper-viewport'))
    press(doc.activeElement, 'Escape')
    assert.equal(dialog.state, 'closed')
    assert.equal(await dialog.result, null)
})

test('toolbar edits the preview and abort restores focus without committing a crop', async t => {
    const doc = decodedImagePage(t)
    const trigger = doc.querySelector('button')
    trigger.focus()
    const lifetime = new doc.defaultView.AbortController()
    const dialog = new CropperDialog('portrait.png', {
        ownerDocument: doc, signal: lifetime.signal, title: 'Profile photo',
        limits: { minScale: 0.5, maxScale: 2, allowRotation: true },
    }).open()
    t.after(() => dialog.destroy())
    const root = dialog.element
    const action = name => root.querySelector('button[aria-label="' + name + '"]')
    assert.ok(action('Zoom in').disabled)
    await new Promise(resolve => setImmediate(resolve))
    const preview = root.querySelector('img')
    const initial = preview.style.transform
    const slider = root.querySelector('input[type="range"]')
    assert.equal(+slider.value, 1)
    action('Zoom in').click()
    assert.ok(+slider.value > 1)
    assert.notEqual(preview.style.transform, initial)
    action('Zoom out').click()
    assert.equal(+slider.value, 1)
    const beforeRotation = preview.style.transform
    action('Rotate right').click()
    assert.notEqual(preview.style.transform, beforeRotation)
    action('Rotate left').click()
    assert.equal(preview.style.transform, beforeRotation)
    slider.value = '1.5'
    slider.dispatchEvent(new doc.defaultView.Event('input'))
    assert.notEqual(preview.style.transform, beforeRotation)
    action('Reset').click()
    assert.equal(preview.style.transform, initial)
    const first = root.querySelector('.oe-cropper-viewport')
    const last = root.querySelector('.oe-cropper-btn--confirm')
    last.focus()
    last.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { bubbles: true, key: 'Tab' }))
    assert.equal(doc.activeElement, first)
    first.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { bubbles: true, key: 'Tab', shiftKey: true }))
    assert.equal(doc.activeElement, last)
    lifetime.abort()
    assert.equal(await dialog.result, null)
    assert.equal(dialog.state, 'closed')
    assert.equal(doc.activeElement, trigger)
    assert.equal(root.isConnected, false)
})

for (const event of ['load', 'error']) {
    test('a cancelled local file releases its URL once on late ' + event, async t => {
        const doc = page(t)
        const released = []
        const events = []
        doc.defaultView.URL.createObjectURL = () => 'blob:portrait'
        doc.defaultView.URL.revokeObjectURL = value => released.push(value)
        const create = doc.createElement.bind(doc)
        const images = []
        doc.createElement = (tag, ...args) => {
            const element = create(tag, ...args)
            if (tag === 'img') images.push(element)
            return element
        }
        const cropper = new Cropper({
            ownerDocument: doc, source: new Blob(['portrait'], { type: 'image/png' }), viewportSize: 64,
        })
        t.after(() => cropper.destroy())
        cropper.on('ready', () => events.push('ready'))
        cropper.on('error', () => events.push('error'))
        await new Promise(resolve => doc.defaultView.setTimeout(resolve, 0))
        const image = images.find(node => node.src === 'blob:portrait')
        assert.ok(image)
        cropper.destroy()
        assert.deepEqual(released, [])
        image.dispatchEvent(new doc.defaultView.Event(event))
        image.dispatchEvent(new doc.defaultView.Event(event))
        await new Promise(resolve => setImmediate(resolve))
        assert.deepEqual(released, ['blob:portrait'])
        assert.deepEqual(events, [])
    })
}
