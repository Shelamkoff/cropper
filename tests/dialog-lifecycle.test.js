import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { Cropper, CropperDialog, Toolbar, TransformState } from '../src/index.js'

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

test('a toolbar owner can temporarily replace and restore its action callback', t => {
    const doc = page(t)
    const toolbar = new Toolbar({ ownerDocument: doc, limits: { minScale: 0.5, maxScale: 2, allowRotation: false } })
    t.after(() => toolbar.destroy())
    const actions = []
    const original = action => actions.push(action)
    const temporary = action => actions.push('temporary:' + action)
    toolbar.onAction = original
    const saved = toolbar.onAction
    const zoom = toolbar.element.querySelector('[aria-label="Zoom in"]')
    toolbar.onAction = temporary
    zoom.click()
    toolbar.onAction = saved
    zoom.click()
    assert.deepEqual(actions, ['temporary:zoomIn', 'zoomIn'])
    assert.equal(toolbar.onAction, original)
    toolbar.destroy()
    assert.equal(toolbar.onAction, null)
})

test('blank localized action labels preserve usable dialog and toolbar controls', async t => {
    const doc = page(t)
    const locale = { confirm: ' ', cancel: '', zoomIn: '', zoomOut: '\t', rotateLeft: ' ', rotateRight: '  ', reset: ' ' }
    const dialog = new CropperDialog('unused.png', {
        ownerDocument: doc, locale, limits: { allowRotation: true },
        confirmText: '  ', cancelText: '',
    })
    t.after(() => dialog.destroy())
    const root = dialog.element
    assert.deepEqual([...root.querySelectorAll('button')].map(button =>
        (button.getAttribute('aria-label') ?? button.textContent).trim()
    ), ['Zoom out', 'Zoom in', 'Rotate left', 'Rotate right', 'Reset', 'Cancel', 'Apply'])
    assert.equal(root.querySelector('input[type="range"]').getAttribute('aria-label'), 'Zoom out / Zoom in')
    dialog.destroy()
    assert.equal(await dialog.result, null)

    const localized = new CropperDialog('unused.png', {
        ownerDocument: doc, toolbar: false,
        confirmText: ' ', cancelText: 'Вернуться',
        locale: { confirm: 'Сохранить', cancel: 'Отмена' },
    })
    t.after(() => localized.destroy())
    assert.deepEqual([...localized.element.querySelectorAll('button')].map(button =>
        button.textContent
    ), ['Вернуться', 'Сохранить'])
})

test('modal titles keep a nonblank accessible name even when the heading is hidden', async t => {
    const doc = page(t)
    for (const [options, heading, label] of [
        [{}, 'Crop image', null],
        [{ title: 'User picture', locale: { title: 'Фото' } }, 'User picture', null],
        [{ locale: { title: 'Фото' } }, 'Фото', null],
        [{ title: '' }, null, 'Crop image'],
        [{ title: '', locale: { title: 'Фото' } }, null, 'Фото'],
        [{ locale: { title: '' } }, null, 'Crop image'],
        [{ title: '', locale: { title: '' } }, null, 'Crop image'],
        [{ title: '  ' }, null, 'Crop image'],
        [{ title: ' \t ', locale: { title: 'Фото' } }, null, 'Фото'],
        [{ locale: { title: '\t  ' } }, null, 'Crop image'],
        [{ title: '', locale: { title: ' \u00a0 ' } }, null, 'Crop image'],
        [{ title: '  User picture  ' }, '  User picture  ', null],
    ]) {
        const dialog = new CropperDialog('unused.png', { ownerDocument: doc, toolbar: false, ...options })
        try {
            const panel = dialog.element.querySelector('[role="dialog"]')
            const title = panel.querySelector('.oe-cropper-title')
            assert.equal(title?.textContent ?? null, heading, JSON.stringify(options))
            assert.equal(panel.getAttribute('aria-label'), label, JSON.stringify(options))
            assert.equal(panel.getAttribute('aria-labelledby'), title?.id ?? null, JSON.stringify(options))
        } finally { dialog.destroy() }
        assert.equal(await dialog.result, null)
    }
})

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

test('a supplied malformed shape strategy is rejected, not replaced with the default shape', async t => {
    const doc = decodedImagePage(t)
    const source = 'portrait.png'
    const options = { ownerDocument: doc, interactions: [], shape: { type: 'rectangle', aspectRatio: 2 } }
    for (const shapeStrategy of [null, false, 0, '', NaN, {}, [], 1]) {
        let cropper
        try {
            assert.throws(() => {
                cropper = new Cropper({ ...options, source, shapeStrategy })
            }, { name: 'TypeError', message: /shapeStrategy.*IShapeStrategy/ })
        } finally { cropper?.destroy() }
        const dialog = new CropperDialog(source, { ...options, shapeStrategy })
        try {
            assert.throws(() => dialog.open(), { name: 'TypeError', message: /shapeStrategy.*IShapeStrategy/ })
            assert.equal(dialog.state, 'destroyed')
            assert.equal(await dialog.result, null)
            assert.equal(dialog.element.isConnected, false)
        } finally { dialog.destroy() }
    }
})

test('shape strategy omission and valid accessor-backed strategies preserve their selected mask', async t => {
    const doc = decodedImagePage(t)
    const options = { ownerDocument: doc, source: 'portrait.png', interactions: [], shape: { type: 'rectangle', aspectRatio: 2 } }
    let renders = 0, releases = 0
    class CustomShape {
        get renderMask() { return (_size, owner) => {
            assert.equal(owner, doc)
            renders++
            const mask = owner.createElement('div')
            mask.className = 'custom-test-mask'
            return mask
        } }
        get getClipRegion() { return () => ({ type: 'rect', cx: 30, cy: 30, rx: 10, ry: 10 }) }
        get update() { return () => {} }
        get destroy() { return () => { releases++ } }
    }
    const callable = Object.assign(() => {}, {
        renderMask: (_size, owner) => {
            renders++
            const mask = owner.createElement('div')
            mask.className = 'custom-test-mask'
            return mask
        },
        getClipRegion: () => ({ type: 'rect', cx: 30, cy: 30, rx: 10, ry: 10 }),
        update() {},
        destroy() { releases++ },
    })
    for (const [extra, expected] of [[{}, '.oe-cropper-mask--rect'],
        [{ shapeStrategy: undefined }, '.oe-cropper-mask--rect'],
        [{ shapeStrategy: new CustomShape() }, '.custom-test-mask'],
        [{ shapeStrategy: callable }, '.custom-test-mask']]) {
        const cropper = new Cropper({ ...options, ...extra })
        try {
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
            assert.ok(cropper.element.querySelector(expected))
            if (extra.shapeStrategy) assert.equal(cropper.element.querySelector('.oe-cropper-mask--rect'), null)
        } finally { cropper.destroy() }
    }
    assert.equal(renders, 2)
    assert.equal(releases, 2)
})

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

test('a responsive fit updates the preview even when no transform change is needed', async t => {
    const doc = decodedImagePage(t)
    let resize
    doc.defaultView.ResizeObserver = class {
        constructor(notify) { resize = (width, height) => notify([{ contentRect: { width, height } }]) }
        observe() {}
        disconnect() {}
    }
    const cropper = new Cropper({ source: 'portrait.png', container: doc.body, viewportSize: 200 })
    t.after(() => cropper.destroy())
    await new Promise((resolve, reject) => {
        cropper.once('ready', resolve)
        cropper.once('error', ({ error }) => reject(error))
    })
    const changes = []
    cropper.on('change', ({ transform }) => changes.push(transform))
    resize(400, 200)
    assert.deepEqual(changes, [{ x: 0, y: 0, scale: 1, rotation: 0 }])
    assert.deepEqual(cropper.getTransform(), changes[0])
    resize(200, 100)
    assert.equal(cropper.element.querySelector('img').style.width, '200px')
    assert.equal(changes.length, 1)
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

test('failed viewport observation releases the partial registration and reports the original error', async t => {
    const doc = decodedImagePage(t)
    const failure = new Error('registration failed')
    const observed = new Set()
    doc.defaultView.ResizeObserver = class {
        observe(node) { observed.add(node); throw failure }
        disconnect() { observed.clear() }
    }
    const cropper = new Cropper({ container: doc.querySelector('main'), source: 'portrait.png' })
    t.after(() => cropper.destroy())
    const { error } = await new Promise(resolve => cropper.once('error', resolve))
    assert.equal(error, failure)
    assert.equal(observed.size, 0)
    assert.equal(cropper.ready, false)
})

test('a disconnect failure cannot strand the viewport or its custom mask', async t => {
    const doc = decodedImagePage(t)
    const host = doc.querySelector('main')
    const failure = new Error('disconnect failed')
    doc.defaultView.ResizeObserver = class {
        observe() {}
        disconnect() { throw failure }
    }
    const errors = []
    t.mock.method(console, 'error', (message, error) => errors.push(error))
    let released = 0
    const cropper = new Cropper({
        container: host, source: 'portrait.png',
        shapeStrategy: {
            renderMask: () => doc.createElement('div'),
            getClipRegion() {},
            update() {},
            destroy() { released++ },
        },
    })
    await new Promise(resolve => cropper.once('ready', resolve))
    cropper.destroy()
    cropper.destroy()
    assert.equal(host.childElementCount, 0)
    assert.equal(released, 1)
    assert.deepEqual(errors, [failure])
})

test('a deferred Blob source assignment failure revokes its URL and reaches the error subscriber', async t => {
    const doc = page(t)
    const view = doc.defaultView
    const failure = new Error('source was rejected')
    const revoked = []
    view.URL.createObjectURL = () => 'blob:fixture'
    view.URL.revokeObjectURL = url => revoked.push(url)
    let start
    view.setTimeout = callback => { start = callback; return 0 }
    Object.defineProperty(view.HTMLImageElement.prototype, 'src', {
        set() { throw failure },
    })
    const cropper = new Cropper({ ownerDocument: doc, source: new Blob(['image']) })
    t.after(() => cropper.destroy())
    const errors = []
    cropper.once('error', ({ error }) => errors.push(error))
    start()
    await Promise.resolve()
    cropper.destroy()
    assert.deepEqual(errors, [failure])
    assert.deepEqual(revoked, ['blob:fixture'])
})

test('a timer registration error cannot leak an unsubmitted Blob URL', async t => {
    const doc = page(t)
    const view = doc.defaultView
    const failure = new Error('timer unavailable')
    const revoked = []
    view.URL.createObjectURL = () => 'blob:pending'
    view.URL.revokeObjectURL = url => revoked.push(url)
    view.setTimeout = () => { throw failure }
    const cropper = new Cropper({ ownerDocument: doc, source: new Blob(['image']) })
    t.after(() => cropper.destroy())
    const { error } = await new Promise(resolve => cropper.once('error', resolve))
    assert.equal(error, failure)
    assert.deepEqual(revoked, ['blob:pending'])
})

test('failed listener registration on a borrowed image leaves no pending load handlers', async t => {
    const doc = page(t)
    const source = doc.createElement('img')
    const failure = new Error('registration failed')
    const active = new Set()
    const add = source.addEventListener.bind(source)
    const remove = source.removeEventListener.bind(source)
    source.addEventListener = (name, handler) => {
        add(name, handler)
        active.add(handler)
        if (name === 'error') throw failure
    }
    source.removeEventListener = (name, handler) => {
        active.delete(handler)
        remove(name, handler)
    }
    const cropper = new Cropper({ ownerDocument: doc, source })
    t.after(() => cropper.destroy())
    const { error } = await new Promise(resolve => cropper.once('error', resolve))
    assert.equal(error, failure)
    assert.equal(active.size, 0)
})

test('a late append failure leaves no orphaned overlay and permits a retry', async t => {
    const doc = page(t)
    const host = doc.querySelector('main')
    const dialog = new CropperDialog('first.png', { ownerDocument: doc })
    t.after(() => dialog.destroy())
    const failure = new Error('insertion failed after mounting')
    const append = host.appendChild.bind(host)
    host.appendChild = node => { append(node); throw failure }
    assert.throws(() => dialog.open(host), error => error === failure)
    assert.equal(dialog.element.isConnected, false)
    assert.equal(dialog.state, 'idle')
    host.appendChild = append
    dialog.open(host)
    doc.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape' }))
    assert.equal(dialog.state, 'closed')
    assert.equal(await dialog.result, null)
})

for (const fail of [false, true]) {
    test('cancel before append completes stays terminal even on late failure: ' + fail, async t => {
        const doc = page(t)
        const host = doc.querySelector('main')
        const dialog = new CropperDialog('pending.png', { ownerDocument: doc })
        t.after(() => dialog.destroy())
        const append = host.appendChild.bind(host)
        host.appendChild = node => {
            dialog.cancel()
            append(node)
            if (fail) throw new Error('late error')
            return node
        }
        if (fail) assert.throws(() => dialog.open(host), /late error/)
        else dialog.open(host)
        assert.equal(await dialog.result, null)
        assert.equal(dialog.state, 'closed')
        assert.equal(dialog.element.isConnected, false)
    })
}

test('failed abort listener registration immediately releases the owned Blob URL', async t => {
    const doc = page(t)
    const view = doc.defaultView
    const failure = new Error('registration failed')
    const revoked = []
    view.URL.createObjectURL = () => 'blob:owned'
    view.URL.revokeObjectURL = url => revoked.push(url)
    const add = view.AbortSignal.prototype.addEventListener
    t.mock.method(view.AbortSignal.prototype, 'addEventListener', function (type, ...args) {
        add.call(this, type, ...args)
        if (type === 'abort') throw failure
    })
    const cropper = new Cropper({ ownerDocument: doc, source: new Blob(['image']) })
    t.after(() => cropper.destroy())
    const { error } = await new Promise(resolve => cropper.once('error', resolve))
    assert.equal(error, failure)
    assert.deepEqual(revoked, ['blob:owned'])
    cropper.destroy()
    assert.deepEqual(revoked, ['blob:owned'])
})

test('failed document key registration rolls back the dialog and allows a working retry', async t => {
    const doc = page(t)
    const dialog = new CropperDialog('portrait.png', { ownerDocument: doc })
    t.after(() => dialog.destroy())
    const add = doc.addEventListener.bind(doc)
    const failure = new Error('registration failed')
    let fail = true
    t.mock.method(doc, 'addEventListener', (name, ...args) => {
        if (name === 'keydown' && fail) {
            fail = false
            throw failure
        }
        add(name, ...args)
    })
    assert.throws(() => dialog.open(), error => error === failure)
    assert.equal(dialog.state, 'idle')
    assert.equal(dialog.element.isConnected, false)
    dialog.open()
    doc.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape' }))
    assert.equal(dialog.state, 'closed')
    assert.equal(await dialog.result, null)
})

test('aborting during key registration releases the late document listener', async t => {
    const doc = page(t)
    const lifetime = new doc.defaultView.AbortController()
    const dialog = new CropperDialog('portrait.png', { ownerDocument: doc, signal: lifetime.signal })
    t.after(() => dialog.destroy())
    const add = doc.addEventListener.bind(doc)
    const remove = doc.removeEventListener.bind(doc)
    const listeners = new Set()
    t.mock.method(doc, 'addEventListener', (name, handler, ...options) => {
        if (name === 'keydown') {
            lifetime.abort()
            listeners.add(handler)
        }
        add(name, handler, ...options)
    })
    t.mock.method(doc, 'removeEventListener', (name, handler, ...options) => {
        if (name === 'keydown') listeners.delete(handler)
        remove(name, handler, ...options)
    })
    dialog.open()
    assert.equal(await dialog.result, null)
    assert.equal(dialog.state, 'closed')
    assert.equal(listeners.size, 0)
})

function waitForReady(cropper) {
    return new Promise((resolve, reject) => {
        cropper.once('ready', resolve)
        cropper.once('error', ({ error }) => reject(error))
    })
}

test('cropper initializes with the image and host supplied by class getters', async t => {
    const doc = decodedImagePage(t)
    const host = doc.querySelector('main')
    let reads = 0
    class Settings {
        get source() { reads++; return 'photo.png' }
        get container() { return host }
        get theme() { return 'light' }
    }

    const cropper = new Cropper(new Settings())
    t.after(() => cropper.destroy())
    await waitForReady(cropper)
    assert.equal(cropper.element.parentNode, host)
    assert.equal(cropper.element.classList.contains('oe-theme-light'), true)
    assert.equal(reads, 1)
})

test('a dialog uses the same cancellation signal throughout its lifetime', async t => {
    const doc = decodedImagePage(t)
    const owner = new doc.defaultView.AbortController()
    const other = new doc.defaultView.AbortController()
    let reads = 0
    const dialog = new CropperDialog('photo.png', {
        ownerDocument: doc,
        get signal() { return ++reads === 1 ? owner.signal : other.signal },
    }).open()
    t.after(() => dialog.destroy())
    owner.abort()
    assert.equal(dialog.state, 'closed')
    assert.equal(await dialog.result, null)
    assert.equal(reads, 1)
})

test('inherited size and transform fields determine the initial crop', async t => {
    const doc = decodedImagePage(t)
    class Size {
        get width() { return 200 }
        get height() { return 200 }
    }
    class Limits {
        get maxScale() { return 2 }
    }
    class InitialTransform {
        get scale() { return 3 }
    }
    const cropper = new Cropper({
        ownerDocument: doc, source: 'portrait.png', viewportSize: new Size(),
        limits: new Limits(), initialTransform: new InitialTransform(),
    })
    t.after(() => cropper.destroy())
    await waitForReady(cropper)
    assert.deepEqual(cropper.getTransform(), { x: 0, y: 50, scale: 2, rotation: 0 })
})

test('the dialog reads deferred viewport dimensions when opened', async t => {
    const doc = decodedImagePage(t)
    let width = 0
    const dialog = new CropperDialog('photo.png', {
        ownerDocument: doc, viewportSize: { get width() { return width }, height: 200 },
    })
    t.after(() => dialog.destroy())
    width = 300
    dialog.open()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(dialog.element.querySelector('.oe-cropper-viewport').style.width, '300px')
})

for (const action of ['abort', 'cancel', 'destroy', 'none']) {
    test(`a dialog ${action} during deferred viewport setup retains no retired cropper`, async t => {
        const doc = decodedImagePage(t)
        const opener = doc.querySelector('button')
        opener.focus()
        const view = doc.defaultView
        const owner = new view.AbortController()
        const urls = new Set()
        view.URL.createObjectURL = () => { urls.add('blob:fixture'); return 'blob:fixture' }
        view.URL.revokeObjectURL = url => urls.delete(url)
        let reads = 0, renders = 0, releases = 0
        let dialog
        const size = {
            get width() {
                reads++
                if (action === 'abort') owner.abort()
                if (action === 'cancel') dialog.cancel()
                if (action === 'destroy') dialog.destroy()
                return 200
            },
            height: 200,
        }
        dialog = new CropperDialog(new Blob(['fixture']), {
            ownerDocument: doc, signal: owner.signal, viewportSize: size,
            toolbar: false, interactions: [], shapeStrategy: {
                renderMask(_size, ownerDocument) { renders++; return ownerDocument.createElement('div') },
                getClipRegion() { return { type: 'rect', cx: 100, cy: 100, rx: 100, ry: 100 } },
                update() {},
                destroy() { releases++ },
            },
        })
        t.after(() => dialog.destroy())
        dialog.open()
        await new Promise(resolve => view.setTimeout(resolve, 0))
        await new Promise(resolve => setImmediate(resolve))
        if (action === 'none') {
            assert.equal(dialog.state, 'open')
            assert.equal(renders, 1)
            assert.equal(urls.size, 1)
            dialog.cancel()
        }
        assert.equal(await dialog.result, null)
        assert.equal(dialog.state, action === 'destroy' ? 'destroyed' : 'closed')
        dialog.destroy()
        assert.equal(reads, 1)
        assert.equal(releases, 1)
        assert.equal(renders, action === 'none' ? 1 : 0)
        assert.equal(dialog.element.querySelector('.oe-cropper-viewport'), null)
        assert.equal(dialog.element.isConnected, false)
        assert.equal(urls.size, 0)
        assert.equal(doc.activeElement, opener)
    })
}

test('a deferred configuration failure after owner cancellation preserves the original error', async t => {
    const doc = decodedImagePage(t)
    const owner = new doc.defaultView.AbortController()
    const failure = new Error('viewport measurement failed')
    const dialog = new CropperDialog('portrait.png', {
        ownerDocument: doc, signal: owner.signal,
        viewportSize: { get width() { owner.abort(); throw failure }, height: 200 },
    })
    t.after(() => dialog.destroy())
    assert.throws(() => dialog.open(), error => error === failure)
    assert.equal(await dialog.result, null)
    assert.equal(dialog.state, 'closed')
    assert.equal(dialog.element.isConnected, false)
})

test('setTransform accepts the exported TransformState and partial accessors', async t => {
    const doc = decodedImagePage(t)
    const cropper = new Cropper({ ownerDocument: doc, source: 'photo.png' })
    t.after(() => cropper.destroy())
    await waitForReady(cropper)
    cropper.setTransform(new TransformState(7, 8, 3, 0))
    cropper.setTransform(Object.create({ y: 12 }))
    assert.deepEqual(cropper.getTransform(), { x: 7, y: 12, scale: 3, rotation: 0 })
})

test('setTransform reads partial accessors before merging the current live transform', async t => {
    const doc = decodedImagePage(t)
    const cropper = new Cropper({ ownerDocument: doc, source: 'photo.png', interactions: [] })
    t.after(() => cropper.destroy())
    await waitForReady(cropper)
    const initial = cropper.getTransform()
    const edits = []
    cropper.on('change', ({ transform }) => edits.push(transform))
    let reads = 0
    cropper.setTransform(Object.create({
        get x() {
            reads++
            cropper.setTransform({ y: 71, x: 25 })
            return 12
        },
    }))
    assert.equal(reads, 1)
    assert.deepEqual(edits, [{ ...initial, x: 25, y: 71 }, { ...initial, x: 12, y: 71 }])
    const sentinel = new Error('partial read failed')
    assert.throws(() => cropper.setTransform({
        get scale() { cropper.setTransform({ y: 73 }); throw sentinel },
    }), error => error === sentinel)
    cropper.setTransform({
        get x() { cropper.setTransform({ y: 75 }); return 12 },
    })
    assert.deepEqual(edits.slice(2), [{ ...initial, x: 12, y: 73 }, { ...initial, x: 12, y: 75 }])
    assert.deepEqual(cropper.getTransform(), edits[3])
    assert.equal(cropper.element.querySelector('img').style.transform, 'translate(12px, 75px) rotate(0deg)')
})

test('setTransform cannot publish a retired transform after an accessor destroys the cropper', async t => {
    const doc = decodedImagePage(t)
    for (const throws of [false, true]) {
        const cropper = new Cropper({ ownerDocument: doc, source: 'photo.png', interactions: [] })
        await waitForReady(cropper)
        const initial = cropper.getTransform()
        const events = []
        cropper.on('change', () => events.push('change'))
        cropper.on('destroy', () => events.push('destroy'))
        const sentinel = new Error('partial read failed after destroy')
        assert.throws(() => cropper.setTransform({
            get x() { cropper.destroy(); if (throws) throw sentinel; return 12 },
        }), error => throws ? error === sentinel : /destroyed/.test(error.message))
        assert.deepEqual(cropper.getTransform(), initial)
        assert.equal(cropper.ready, false)
        assert.equal(cropper.element, null)
        assert.deepEqual(events, ['destroy'])
    }
})

test('dialog toolbar zoom uses the configured crop viewport when layout is unavailable', async t => {
    const doc = decodedImagePage(t)
    let context
    const dialog = new CropperDialog('photo.png', {
        ownerDocument: doc, viewportSize: { width: 220, height: 180 },
        limits: { minScale: 0.5, maxScale: 2 },
        customInteractions: [{ enabled: true, attach(ctx) { context = ctx }, detach() {} }],
    }).open()
    t.after(() => dialog.destroy())
    await new Promise(resolve => setImmediate(resolve))
    const button = name => dialog.element.querySelector('button[aria-label="' + name + '"]')
    const initial = context.getTransform()
    assert.equal(button('Zoom in').disabled, false)
    const assertZoom = scale => {
        const { x, y, rotation } = initial
        const ratio = scale / initial.scale
        assert.deepEqual(context.getTransform(), {
            x: 110 - (110 - x) * ratio, y: 90 - (90 - y) * ratio, scale, rotation,
        })
    }
    button('Zoom in').click()
    assertZoom(1.1)
    button('Reset').click()
    button('Zoom out').click()
    assertZoom(0.9)
    button('Reset').click()
    const slider = dialog.element.querySelector('input[type="range"]')
    slider.value = '2'
    slider.dispatchEvent(new doc.defaultView.Event('input'))
    assertZoom(2)
})

test('stacked dialogs focus and restore their controls without Array.prototype.at', async t => {
    const doc = page(t)
    const trigger = doc.querySelector('button')
    trigger.focus()
    const first = new CropperDialog('first.png', { ownerDocument: doc })
    const second = new CropperDialog('next.png', { ownerDocument: doc })
    t.after(() => { second.destroy(); first.destroy() })

    const at = Array.prototype.at
    try {
        Array.prototype.at = undefined
        first.open()
        await Promise.resolve()
        assert.ok(first.element.contains(doc.activeElement))
        second.open()
        await Promise.resolve()
        assert.ok(second.element.contains(doc.activeElement))
        second.cancel()
        await second.result
        assert.ok(first.element.contains(doc.activeElement))
        first.cancel()
        await first.result
        assert.equal(doc.activeElement, trigger)
    } finally {
        Array.prototype.at = at
    }
})

test('closing a child modal restores its invoking control in the surviving dialog', async t => {
    const doc = decodedImagePage(t)
    const source = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%224%22 height=%224%22/%3E'
    const trigger = doc.querySelector('button')
    trigger.focus()
    const first = new CropperDialog(source, { ownerDocument: doc }).open()
    t.after(() => first.destroy())
    await new Promise(resolve => setImmediate(resolve))
    const control = first.element.querySelector('.oe-cropper-btn--cancel')
    const root = first.element.querySelector('.oe-cropper-dialog')

    control.focus()
    assert.equal(doc.activeElement, control)
    const second = new CropperDialog(source, { ownerDocument: doc }).open()
    t.after(() => second.destroy())
    await Promise.resolve()
    second.cancel()
    assert.equal(await second.result, null)
    assert.equal(doc.activeElement, control)

    const third = new CropperDialog(source, { ownerDocument: doc }).open()
    t.after(() => third.destroy())
    await Promise.resolve()
    control.disabled = true
    third.cancel()
    await third.result
    assert.equal(doc.activeElement, root, 'disabled invoking control falls back to the surviving dialog')

    const other = first.element.querySelector('.oe-cropper-toolbar__btn--reset')
    other.focus()
    assert.equal(doc.activeElement, other)
    const fourth = new CropperDialog(source, { ownerDocument: doc }).open()
    t.after(() => fourth.destroy())
    await Promise.resolve()
    other.remove()
    fourth.cancel()
    await fourth.result
    assert.equal(doc.activeElement, root, 'removed invoking control falls back to the surviving dialog')

    first.cancel()
    await first.result
    assert.equal(doc.activeElement, trigger)
})

for (const shadow of [false, true]) {
    test(`dialog respects custom control key ownership in ${shadow ? 'shadow' : 'light'} DOM`, async t => {
        const doc = decodedImagePage(t)
        const source = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%224%22 height=%224%22/%3E'
        const trigger = doc.querySelector('button')
        trigger.focus()
        const outer = new CropperDialog(source, { ownerDocument: doc }).open()
        t.after(() => outer.destroy())
        await new Promise(resolve => setImmediate(resolve))
        const invoking = outer.element.querySelector('.oe-cropper-btn--cancel')
        invoking.focus()
        let input
        let consumeEscape = true
        const shapeStrategy = {
            renderMask(_size, ownerDocument) {
                const mask = ownerDocument.createElement('div')
                input = ownerDocument.createElement('input')
                ;(shadow ? mask.attachShadow({ mode: 'open' }) : mask).append(input)
                input.addEventListener('keydown', event => {
                    if (consumeEscape && event.key === 'Escape') event.preventDefault()
                })
                return mask
            },
            getClipRegion({ width, height }) {
                return { type: 'rect', cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2 }
            },
            update() {},
            destroy() {},
        }
        const dialog = new CropperDialog(source, { ownerDocument: doc, shapeStrategy }).open()
        t.after(() => dialog.destroy())
        await new Promise(resolve => setImmediate(resolve))
        const key = (target, key) => {
            const event = new doc.defaultView.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true })
            target.dispatchEvent(event)
            return event
        }
        input.focus()
        assert.equal(input.getRootNode().activeElement, input)
        assert.equal(key(input, 'Escape').defaultPrevented, true)
        assert.equal(dialog.state, 'open', 'a key consumed by the custom control must not close the modal')
        assert.equal(outer.state, 'open')
        assert.equal(input.getRootNode().activeElement, input)

        const last = dialog.element.querySelector('.oe-cropper-btn--confirm')
        const first = dialog.element.querySelector('.oe-cropper-viewport')
        last.focus()
        last.addEventListener('keydown', event => { if (event.key === 'Tab') event.preventDefault() }, { once: true })
        assert.equal(key(last, 'Tab').defaultPrevented, true)
        assert.equal(doc.activeElement, last, 'a consumed Tab must not move modal focus')
        assert.equal(key(last, 'Tab').defaultPrevented, true)
        assert.equal(doc.activeElement, first, 'ordinary Tab still wraps inside the modal')

        consumeEscape = false
        input.focus()
        assert.equal(key(input, 'Escape').defaultPrevented, true, 'the dialog consumes an Escape it handles')
        assert.equal(await dialog.result, null)
        assert.equal(outer.state, 'open', 'only the top dialog closes')
        assert.equal(doc.activeElement, invoking)
        outer.cancel()
        assert.equal(await outer.result, null)
        assert.equal(doc.activeElement, trigger)
    })
}


for (const [section, field] of [
    ['output', 'width'], ['output', 'fillColor'], ['limits', 'minScale'],
    ['limits', 'maxScale'], ['limits', 'allowRotation'],
    ['initialTransform', 'x'], ['initialTransform', 'y'],
]) {
    test(`constructor treats undefined ${section}.${field} as omitted`, async t => {
        const doc = decodedImagePage(t)
        const source = 'portrait.png'
        const viewportSize = field === 'x' ? { width: 200, height: 75 } : 200
        let reads = 0
        const options = { ownerDocument: doc, viewportSize, interactions: [],
            [section]: { get [field]() { reads++; return undefined } } }
        const baseline = field === 'x'
            ? { x: 25, y: 0, scale: 1, rotation: 0 }
            : { x: 0, y: 50, scale: 1, rotation: 0 }
        const cropper = new Cropper({ ...options, source })
        t.after(() => cropper.destroy())
        await new Promise((resolve, reject) => {
            cropper.once('ready', resolve)
            cropper.once('error', ({ error }) => reject(error))
        })
        assert.equal(reads, 1)
        assert.deepEqual(cropper.getTransform(), baseline)
        cropper.setTransform({ x: 12, y: 13, scale: 2 })
        cropper.reset()
        assert.deepEqual(cropper.getTransform(), baseline)

        const dialog = new CropperDialog(source, options)
        t.after(() => dialog.destroy())
        assert.equal(reads, section === 'limits' ? 2 : 1)
        dialog.open()
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(reads, 2)
        assert.equal(dialog.state, 'open')
        assert.equal(dialog.element.querySelector('.oe-cropper-btn--confirm').disabled, false)
        assert.equal(dialog.element.querySelector('img').style.transform,
            `translate(${baseline.x}px, ${baseline.y}px) rotate(0deg)`)
        dialog.cancel()
        assert.equal(await dialog.result, null)
    })
}


test('undefined constructor defaults do not admit invalid numeric, boolean or fill settings', t => {
    const doc = decodedImagePage(t)
    const source = 'portrait.png'
    const options = { ownerDocument: doc, source, container: doc.querySelector('main') }
    for (const [section, field, invalid] of [
        ['output', 'width', [null, 0, NaN]], ['output', 'fillColor', [null, '']],
        ['limits', 'minScale', [null, 0]], ['limits', 'maxScale', [null, 0]],
        ['limits', 'allowRotation', [null, 0]],
    ]) for (const value of invalid) {
        const patch = { [section]: { [field]: value } }
        assert.throws(() => new Cropper({ ...options, ...patch }))
        let dialog
        try {
            assert.throws(() => {
                dialog = new CropperDialog(source, { ownerDocument: doc, ...patch })
                dialog.open()
            })
        } finally { dialog?.destroy() }
        assert.equal(options.container.childElementCount, 0)
        assert.equal(doc.querySelectorAll('.oe-cropper-overlay').length, 0)
    }
})

test('change listeners run detached unless bound, and off compares the registered identity', async t => {
    const doc = decodedImagePage(t)
    const cropper = new Cropper({ source: 'portrait.png', ownerDocument: doc, interactions: [] })
    t.after(() => cropper.destroy())
    await new Promise((resolve, reject) => {
        cropper.once('ready', resolve)
        cropper.once('error', ({ error }) => reject(error))
    })
    const receivers = [], observed = []
    function listener({ transform }) {
        receivers.push(this)
        observed.push(transform.x)
    }
    const owner = {}, bound = listener.bind(owner)
    cropper.on('change', listener)
    cropper.once('change', listener)
    cropper.on('change', bound)
    cropper.once('change', bound)
    cropper.setTransform({ x: 7 })
    cropper.off('change', listener)
    cropper.setTransform({ x: 8 })
    cropper.off('change', bound)
    cropper.setTransform({ x: 9 })
    assert.deepEqual(receivers, [undefined, undefined, owner, owner, owner])
    assert.deepEqual(observed, [7, 7, 7, 7, 8])
})

test('interaction setup rollback retires each handler once if detach destroys the cropper', async t => {
    const doc = decodedImagePage(t)
    const host = doc.querySelector('main')
    const trace = []
    const failure = new Error('Interaction attachment failed')
    let cropper
    const handler = (name, { fail = false, destroy = false } = {}) => ({
        enabled: true,
        attach() { trace.push('attach:' + name); if (fail) throw failure },
        detach() { trace.push('detach:' + name); if (destroy) cropper.destroy() },
    })
    cropper = new Cropper({
        ownerDocument: doc, source: 'portrait.png', container: host, interactions: [],
        customInteractions: [handler('first'), handler('second', { destroy: true }), handler('failed', { fail: true })],
    })
    t.after(() => cropper.destroy())
    cropper.on('error', () => trace.push('error'))
    cropper.on('ready', () => trace.push('ready'))
    await new Promise(resolve => cropper.once('destroy', () => { trace.push('destroy'); resolve() }))
    cropper.destroy()
    assert.deepEqual(trace, [
        'attach:first', 'attach:second', 'attach:failed',
        'detach:failed', 'detach:second', 'detach:first', 'destroy',
    ])
    assert.equal(cropper.ready, false)
    assert.equal(cropper.element, null)
    assert.equal(host.childElementCount, 0)
})

test('toolbar action callbacks receive the toolbar unless explicitly bound', t => {
    const doc = page(t)
    const toolbar = new Toolbar({ ownerDocument: doc, limits: { minScale: 0.5, maxScale: 2, allowRotation: false } })
    t.after(() => toolbar.destroy())
    const actions = []
    toolbar.onAction = function (action, value) { actions.push([this, action, value]) }
    const installed = toolbar.onAction
    const zoom = toolbar.element.querySelector('[aria-label="Zoom in"]')
    const slider = toolbar.element.querySelector('input[type="range"]')
    zoom.click()
    slider.value = '1.25'
    slider.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }))
    const observer = { actions: [], action(name) { this.actions.push(name) } }
    toolbar.onAction = observer.action.bind(observer)
    zoom.click()
    const arrowActions = []
    toolbar.onAction = action => arrowActions.push(action)
    zoom.click()
    toolbar.onAction = installed
    zoom.click()
    assert.deepEqual(actions, [
        [toolbar, 'zoomIn', undefined], [toolbar, 'zoom', 1.25], [toolbar, 'zoomIn', undefined],
    ])
    assert.deepEqual(observer.actions, ['zoomIn'])
    assert.deepEqual(arrowActions, ['zoomIn'])
    toolbar.destroy()
    assert.equal(toolbar.onAction, null)
})

test('transform edits reject before fit without blocking valid interaction attachment', async t => {
    const doc = decodedImagePage(t)
    const changes = []
    let cropper, attachedBeforeReady = false, reads = 0
    const interaction = {
        enabled: true,
        attach(ctx) {
            attachedBeforeReady = !cropper.ready
            ctx.setTransform({ ...ctx.getTransform(), x: 30, scale: 2 })
        },
        detach() {},
    }
    cropper = new Cropper({
        ownerDocument: doc, source: 'portrait.png', viewportSize: 200,
        initialTransform: { x: 10, scale: 1.5 }, interactions: [], customInteractions: [interaction],
    })
    t.after(() => cropper.destroy())
    cropper.on('change', ({ transform }) => changes.push(transform))
    const ready = new Promise((resolve, reject) => {
        cropper.once('ready', resolve)
        cropper.once('error', ({ error }) => reject(error))
    })
    const provisional = { x: 0, y: 0, scale: 1, rotation: 0 }
    assert.throws(() => cropper.setTransform({ get x() { reads++; return 99 } }), /Image geometry not initialized/)
    cropper.reset()
    assert.equal(reads, 0)
    assert.deepEqual(cropper.getTransform(), provisional)
    assert.deepEqual(changes, [])
    await ready
    const edited = { x: 30, y: 50, scale: 2, rotation: 0 }
    const fitted = { x: 10, y: 50, scale: 1.5, rotation: 0 }
    assert.equal(attachedBeforeReady, true)
    assert.deepEqual(cropper.getTransform(), edited)
    assert.deepEqual(changes, [edited])
    cropper.reset()
    assert.deepEqual(cropper.getTransform(), fitted)
    assert.deepEqual(changes, [edited, fitted])
    cropper.destroy()
    assert.throws(() => cropper.setTransform({ x: 0 }), /destroyed/)
})

test('failed post-fit initialization retires geometry before later transform edits', async t => {
    const doc = decodedImagePage(t)
    const failure = new Error('ordinary attach failure')
    const changes = []
    const cropper = new Cropper({
        ownerDocument: doc, source: 'portrait.png', viewportSize: 200, interactions: [],
        customInteractions: [{ enabled: true, attach(ctx) {
            ctx.setTransform({ ...ctx.getTransform(), x: 31 })
            throw failure
        }, detach() {} }],
    })
    t.after(() => cropper.destroy())
    cropper.on('change', ({ transform }) => changes.push(transform))
    const error = await new Promise(resolve => cropper.once('error', ({ error }) => resolve(error)))
    assert.equal(error, failure)
    const edited = { x: 31, y: 50, scale: 1, rotation: 0 }
    assert.equal(cropper.ready, false)
    assert.equal(cropper.element, null)
    assert.deepEqual(cropper.getTransform(), edited)
    assert.throws(() => cropper.setTransform({ x: 32 }), /Image geometry not initialized/)
    assert.throws(() => cropper.reset(), /Image geometry not initialized/)
    assert.deepEqual(cropper.getTransform(), edited)
    assert.deepEqual(changes, [edited])
})

test('positive open-shadow focus scope delegates internal Tab and manages only dialog boundaries', async t => {
    const doc = decodedImagePage(t)
    let host, first, last, next
    const strategy = {
        renderMask(size, owner) {
            const mask = owner.createElement('div')
            host = owner.createElement('div'); host.tabIndex = 1; mask.append(host)
            const shadow = host.attachShadow({ mode: 'open' })
            first = owner.createElement('input'); last = owner.createElement('textarea'); shadow.append(first, last)
            next = owner.createElement('button'); next.tabIndex = 3; mask.append(next)
            return mask
        },
        getClipRegion({ width, height }) { return { type: 'rect', cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2 } },
        update() {}, destroy() {},
    }
    const opener = doc.querySelector('button'); opener.tabIndex = 2; opener.focus()
    const dialog = new CropperDialog('portrait.png', { ownerDocument: doc, toolbar: false, shapeStrategy: strategy }).open()
    t.after(() => dialog.destroy())
    await new Promise(resolve => setImmediate(resolve))
    const panel = dialog.element.querySelector('[role="dialog"]')
    const apply = dialog.element.querySelector('.oe-cropper-btn--confirm')
    const press = (target, shiftKey = false) => {
        const event = new doc.defaultView.KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true, composed: true })
        target.dispatchEvent(event)
        return event.defaultPrevented
    }
    panel.focus(); assert.equal(press(panel), true); assert.equal(doc.activeElement, host)
    assert.equal(press(host), false, 'native Tab can enter the positive host subtree')
    first.focus(); assert.equal(press(first), false, 'native Tab can move to the next internal control')
    last.focus(); assert.equal(press(last), true); assert.equal(doc.activeElement, next, 'last inner control advances to the next modal positive stop')
    assert.equal(press(next, true), true); assert.equal(host.shadowRoot.activeElement, last, 'reverse entry restores last inner control')
    assert.equal(press(last, true), false)
    first.focus(); assert.equal(press(first, true), false, 'native reverse Tab can reach the nondelegating host')
    host.focus(); assert.equal(press(host, true), true); assert.equal(doc.activeElement, apply, 'scope wraps within the modal')
    dialog.cancel(); assert.equal(await dialog.result, null); assert.equal(doc.activeElement, opener)
})

test('implicit scroll boundary tries native focus but falls back without escaping when unsupported', async t => {
    const doc = decodedImagePage(t)
    let host, first, scroller, next, attempts = 0, scrollFocus = 0, outsideFocus = 0
    const strategy = {
        renderMask(size, owner) {
            const mask = owner.createElement('div')
            host = owner.createElement('div'); host.tabIndex = 1; mask.append(host)
            const shadow = host.attachShadow({ mode: 'open' })
            first = owner.createElement('button'); scroller = owner.createElement('div'); shadow.append(first, scroller)
            scroller.style.overflowY = 'auto'
            Object.defineProperties(scroller, { scrollHeight: { value: 500 }, clientHeight: { value: 60 } })
            // This DOM adapter has no implicit focusability for overflow boxes.
            const native = scroller.focus.bind(scroller)
            scroller.focus = options => { attempts++; native(options) }
            scroller.addEventListener('focus', () => scrollFocus++)
            next = owner.createElement('button'); next.tabIndex = 3; mask.append(next)
            return mask
        },
        getClipRegion({ width, height }) { return { type: 'rect', cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2 } },
        update() {}, destroy() {},
    }
    const opener = doc.querySelector('button'); opener.tabIndex = 2; opener.focus()
    opener.addEventListener('focus', () => outsideFocus++)
    const dialog = new CropperDialog('portrait.png', { ownerDocument: doc, toolbar: false, shapeStrategy: strategy }).open()
    t.after(() => dialog.destroy())
    await new Promise(resolve => setImmediate(resolve))
    const press = (target, shiftKey = false) => {
        const event = new doc.defaultView.KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true, composed: true })
        target.dispatchEvent(event); return event.defaultPrevented
    }
    first.focus()
    assert.equal(press(first), true)
    assert.equal(doc.activeElement, next, 'unsupported implicit focus falls through to the next modal scope')
    assert.equal(attempts, 1, 'try the native implicit stop at the scope boundary')
    assert.equal(press(next, true), true)
    assert.equal(host.shadowRoot.activeElement, first, 'reverse entry falls back to the last definite control')
    assert.equal(attempts, 2)
    assert.equal(scroller.hasAttribute('tabindex'), false)
    assert.equal(scrollFocus, 0); assert.equal(outsideFocus, 0)
    dialog.cancel(); assert.equal(await dialog.result, null); assert.equal(doc.activeElement, opener)
})

test('a delegating positive scope with only an unsupported implicit scroll stop is skipped safely', async t => {
    const doc = decodedImagePage(t)
    let next, scroller, attempts = 0
    const strategy = {
        renderMask(size, owner) {
            const mask = owner.createElement('div'), host = owner.createElement('div')
            host.tabIndex = 1; mask.append(host)
            const shadow = host.attachShadow({ mode: 'open', delegatesFocus: true })
            // This DOM adapter does not implement delegatesFocus or implicit
            // scroll focus. Model the former; let its native focus reject the latter.
            Object.defineProperty(shadow, 'delegatesFocus', { value: true })
            scroller = owner.createElement('div'); shadow.append(scroller)
            scroller.style.overflowY = 'scroll'
            Object.defineProperties(scroller, { scrollHeight: { value: 500 }, clientHeight: { value: 60 } })
            const native = scroller.focus.bind(scroller)
            scroller.focus = options => { attempts++; native(options) }
            next = owner.createElement('button'); next.tabIndex = 3; mask.append(next)
            return mask
        },
        getClipRegion({ width, height }) { return { type: 'rect', cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2 } },
        update() {}, destroy() {},
    }
    const opener = doc.querySelector('button'); opener.tabIndex = 2; opener.focus()
    const dialog = new CropperDialog('portrait.png', { ownerDocument: doc, toolbar: false, shapeStrategy: strategy }).open()
    t.after(() => dialog.destroy())
    await new Promise(resolve => setImmediate(resolve))
    const panel = dialog.element.querySelector('[role="dialog"]')
    const apply = dialog.element.querySelector('.oe-cropper-btn--confirm')
    const press = (target, shiftKey = false) => {
        const event = new doc.defaultView.KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true, composed: true })
        target.dispatchEvent(event); return event.defaultPrevented
    }
    panel.focus(); assert.equal(press(panel), true); assert.equal(doc.activeElement, next)
    assert.equal(press(next, true), true); assert.equal(doc.activeElement, apply)
    assert.equal(attempts, 2); assert.equal(scroller.hasAttribute('tabindex'), false)
    dialog.cancel(); assert.equal(await dialog.result, null); assert.equal(doc.activeElement, opener)
})

test('dialog title ownership checks destination IDs without rewriting external labels', async t => {
    const doc = page(t)
    for (const mode of ['main', 'open', 'closed']) {
        for (const profile of ['host', 'blank', 'custom', 'unchanged']) {
            const wrapper = doc.body.appendChild(doc.createElement('div'))
            const tree = mode === 'main' ? doc : wrapper.attachShadow({ mode })
            const host = (mode === 'main' ? wrapper : tree).appendChild(doc.createElement('main'))
            const dialog = new CropperDialog('unused.png', { ownerDocument: doc, toolbar: false,
                title: profile === 'blank' ? '' : 'Owned title', locale: { title: 'Localized title' } })
            const panel = dialog.element.querySelector('[role=dialog]')
            const title = panel.querySelector('.oe-cropper-title')
            const before = panel.id
            const beforeTitle = title?.id
            const extra = host.appendChild(doc.createElement('span')); extra.id = 'additional-' + mode + '-' + profile
            extra.textContent = 'Additional heading'
            if (profile === 'custom') {
                panel.setAttribute('aria-label', 'Explicit alternative')
                panel.setAttribute('aria-labelledby', beforeTitle + ' ' + extra.id)
            }
            const author = host.appendChild(doc.createElement('div'))
            const authorTitle = host.appendChild(doc.createElement('h2'))
            if (profile !== 'unchanged') {
                author.id = before
                if (beforeTitle) authorTitle.id = beforeTitle
            }
            authorTitle.textContent = 'External heading'
            try {
                dialog.open(host)
                if (profile === 'unchanged') assert.equal(panel.id, before)
                else {
                    assert.notEqual(panel.id, before)
                    assert.equal(tree.getElementById(before), author)
                    if (title) {
                        assert.notEqual(title.id, beforeTitle)
                        assert.equal(tree.getElementById(beforeTitle), authorTitle)
                    }
                }
                if (title) {
                    assert.equal(tree.getElementById(title.id), title)
                    const expected = profile === 'custom' ? title.id + ' ' + extra.id : title.id
                    assert.equal(panel.getAttribute('aria-labelledby'), expected)
                    if (profile === 'custom') assert.equal(panel.getAttribute('aria-label'), 'Explicit alternative')
                } else {
                    assert.equal(panel.getAttribute('aria-labelledby'), null)
                    assert.equal(panel.getAttribute('aria-label'), 'Localized title')
                }
                const committed = panel.id
                dialog.open(host)
                assert.equal(panel.id, committed)
                dialog.cancel()
                assert.equal(await dialog.result, null)
                dialog.open(host)
                assert.equal(panel.id, committed)
            } finally { dialog.destroy(); wrapper.remove() }
        }
    }
})

test('independent dialog modules share one document stack and release its listener', async t => {
    const doc = page(t)
    const { CropperDialog: OtherDialog } = await import('../src/ui/CropperDialog.js?independent-stack-test')
    const originalSymbols = Object.getOwnPropertySymbols(doc)
    const listeners = new Set()
    const add = doc.addEventListener.bind(doc), remove = doc.removeEventListener.bind(doc)
    t.mock.method(doc, 'addEventListener', (name, handler, ...options) => {
        if (name === 'keydown') listeners.add(handler)
        add(name, handler, ...options)
    })
    t.mock.method(doc, 'removeEventListener', (name, handler, ...options) => {
        if (name === 'keydown') listeners.delete(handler)
        remove(name, handler, ...options)
    })
    const opener = doc.querySelector('button')
    opener.focus()
    const lower = new CropperDialog('first.png', { ownerDocument: doc, toolbar: false }).open()
    t.after(() => lower.destroy())
    await Promise.resolve()
    const invokingControl = lower.element.querySelector('.oe-cropper-btn--cancel')
    invokingControl.focus()
    const upper = new OtherDialog('second.png', { ownerDocument: doc, toolbar: false }).open()
    t.after(() => upper.destroy())
    await Promise.resolve()
    assert.equal(listeners.size, 1)
    assert.ok(upper.element.contains(doc.activeElement))
    const press = async key => {
        doc.activeElement.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true }))
        await Promise.resolve()
    }
    await press('Tab')
    assert.ok(upper.element.contains(doc.activeElement))
    await press('Escape')
    assert.equal(upper.state, 'closed')
    assert.equal(lower.state, 'open')
    assert.equal(doc.activeElement, invokingControl)
    assert.equal(listeners.size, 1)
    await press('Escape')
    assert.equal(lower.state, 'closed')
    assert.equal(doc.activeElement, opener)
    assert.equal(await upper.result, null)
    assert.equal(await lower.result, null)
    upper.destroy(); lower.destroy()
    assert.equal(listeners.size, 0)
    assert.deepEqual(Object.getOwnPropertySymbols(doc), originalSymbols)
})

test('standalone toolbar captures the range it uses to clamp scale updates', t => {
    const doc = page(t)
    const limits = { minScale: .5, maxScale: 2, allowRotation: false }
    const first = new Toolbar({ ownerDocument: doc, limits })
    t.after(() => first.destroy())
    Object.assign(limits, { minScale: 1.5, maxScale: 4, allowRotation: true })
    const second = new Toolbar({ ownerDocument: doc, limits })
    t.after(() => second.destroy())
    first.updateScale(.75)
    second.updateScale(3)
    const a = first.element.querySelector('input[type="range"]')
    const b = second.element.querySelector('input[type="range"]')
    assert.deepEqual([a.min, a.max, a.valueAsNumber], ['0.5', '2', .75])
    assert.deepEqual([b.min, b.max, b.valueAsNumber], ['1.5', '4', 3])
    assert.equal(first.element.querySelectorAll('.oe-cropper-toolbar__btn--rotate-left').length, 0)
    assert.equal(second.element.querySelectorAll('.oe-cropper-toolbar__btn--rotate-left').length, 1)
    first.updateScale(-1)
    second.updateScale(10)
    assert.equal(a.valueAsNumber, .5)
    assert.equal(b.valueAsNumber, 4)
})

test('toolbar reads each consumed structural limit once and rejects the first invalid range', t => {
    const doc = page(t)
    const reads = { minScale: 0, maxScale: 0, allowRotation: 0 }
    const initial = { minScale: .5, maxScale: 2, allowRotation: false }
    const later = { minScale: 1.5, maxScale: 4, allowRotation: true }
    const prototype = {}
    for (const key of Object.keys(reads)) {
        Object.defineProperty(prototype, key, {
            get() { return (++reads[key] === 1 ? initial : later)[key] },
        })
    }
    const toolbar = new Toolbar({ ownerDocument: doc, limits: Object.create(prototype) })
    t.after(() => toolbar.destroy())
    toolbar.updateScale(.75)
    const slider = toolbar.element.querySelector('input[type="range"]')
    assert.deepEqual([slider.min, slider.max, slider.valueAsNumber], ['0.5', '2', .75])
    assert.deepEqual(reads, { minScale: 1, maxScale: 1, allowRotation: 1 })
    for (const [field, invalid] of [['minScale', -1], ['maxScale', .25], ['minScale', NaN], ['maxScale', Infinity]]) {
        let count = 0
        assert.throws(() => new Toolbar({ ownerDocument: doc, limits: {
            ...initial, get [field]() { return ++count === 1 ? invalid : initial[field] },
        } }), RangeError)
        assert.equal(count, 1)
    }
})

test('cropper interaction contexts expose detached size and limit snapshots', async t => {
    const doc = decodedImagePage(t)
    const contexts = []
    const handler = () => ({ enabled: true, attach(ctx) { contexts.push(ctx) }, detach() {} })
    const cropper = new Cropper({
        ownerDocument: doc, source: 'portrait.png', viewportSize: { width: 200, height: 100 },
        interactions: [], limits: { minScale: .5, maxScale: 2, allowRotation: true },
        customInteractions: [handler(), handler()],
    })
    t.after(() => cropper.destroy())
    await waitForReady(cropper)
    const [first, second] = contexts
    const localSize = first.viewportSize
    const localLimits = first.limits
    localSize.width = 20
    localLimits.maxScale = .75
    localLimits.allowRotation = false
    const expectedSize = { width: 200, height: 100 }
    const expectedLimits = { minScale: .5, maxScale: 2, allowRotation: true }
    assert.deepEqual(first.viewportSize, expectedSize)
    assert.deepEqual(second.viewportSize, expectedSize)
    assert.deepEqual(first.limits, expectedLimits)
    assert.deepEqual(second.limits, expectedLimits)
    assert.notEqual(first.viewportSize, first.viewportSize)
    assert.notEqual(first.limits, first.limits)
    assert.deepEqual(localSize, { width: 20, height: 100 })
    assert.deepEqual(localLimits, { minScale: .5, maxScale: .75, allowRotation: false })
    first.setTransform({ x: 10, y: 7, scale: 1.5, rotation: 20 })
    assert.deepEqual(cropper.getTransform(), { x: 10, y: 7, scale: 1.5, rotation: 20 })
    assert.deepEqual(second.getTransform(), cropper.getTransform())
})
