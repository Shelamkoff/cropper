import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright'

let server
let browser
let origin

before(async () => {
    server = spawn(process.execPath, ['scripts/dev-server.mjs'], {
        cwd: new URL('../../', import.meta.url),
        env: { ...process.env, HOST: '127.0.0.1', PORT: '0' },
        stdio: ['ignore', 'pipe', 'inherit'],
    })
    const [output] = await once(server.stdout, 'data')
    origin = output.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    assert.ok(origin, 'Expected the demo server to report its listening address')
    browser = await chromium.launch({
        executablePath: process.env.CROPPER_CHROMIUM_EXECUTABLE || undefined,
    })
}, { timeout: 15_000 })

after(async () => {
    await browser?.close()
    if (server?.exitCode === null && server.signalCode === null) {
        const closed = once(server, 'exit')
        server.kill()
        await closed
    }
})

function testInBrowser(name, run, { query = '?fixture', hasTouch = false } = {}) {
    test(name, { timeout: 30_000 }, async () => {
        const page = await browser.newPage({ hasTouch })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        try {
            await page.goto(`${origin}/tests/browser/lifecycle.html${query}`)
            await run(page)
            assert.deepEqual(errors, [])
        } finally { await page.close() }
    })
}

testInBrowser('the published demo loads and crops locally without external requests', async page => {
    const external = []
    await page.route(/https:\/\//, route => {
        external.push(route.request().url())
        return route.abort()
    })
    await page.goto(`${origin}/index.html`)
    await page.waitForURL('**/demo.html')
    await page.waitForFunction(() => document.body.dataset.status === 'pass', null, { timeout: 5000 })

    await page.getByRole('button', { name: 'Use Sample', exact: true }).first().click()
    await page.getByRole('dialog').getByRole('button', { name: 'Apply', exact: true }).click()
    const modalResult = page.locator('#result-circle img')
    assert.equal(await modalResult.evaluate(async image => {
        await image.decode()
        return image.naturalWidth
    }), 512)

    await page.getByRole('button', { name: 'Load Sample', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('#log .event')?.textContent === 'inline:ready')
    await page.getByRole('button', { name: 'Crop', exact: true }).click()
    const inlineResult = page.locator('#result-inline img')
    assert.equal(await inlineResult.evaluate(async image => {
        await image.decode()
        return image.naturalWidth
    }), 512)
    assert.deepEqual(external, [])
})

testInBrowser('the demo releases old result URLs when replacing or clearing a crop', async page => {
    await page.addInitScript(() => {
        const create = URL.createObjectURL.bind(URL)
        const revoke = URL.revokeObjectURL.bind(URL)
        const active = new Set()
        URL.createObjectURL = (blob) => {
            const url = create(blob)
            active.add(url)
            return url
        }
        URL.revokeObjectURL = (url) => {
            active.delete(url)
            revoke(url)
        }
        window.activeCropperUrls = active
    })
    await page.goto(`${origin}/demo.html`)
    await page.waitForFunction(() => document.body.dataset.status === 'pass', null, { timeout: 5000 })

    const sample = page.getByRole('button', { name: 'Use Sample', exact: true }).first()
    const dialog = page.getByRole('dialog')
    const preview = page.locator('#result-circle img')
    for (let index = 0; index < 2; index += 1) {
        const previous = await preview.count() ? await preview.getAttribute('src') : null
        await sample.click()
        await dialog.getByRole('button', { name: 'Apply', exact: true }).click()
        await page.waitForFunction((previous) => {
            const preview = document.querySelector('#result-circle img')
            return preview && preview.getAttribute('src') !== previous
        }, previous)
        assert.deepEqual(await page.evaluate(() => [...window.activeCropperUrls]), [await preview.getAttribute('src')])
    }

    await sample.click()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('#result-circle').textContent === 'Cancelled')
    assert.deepEqual(await page.evaluate(() => [...window.activeCropperUrls]), [])
})

testInBrowser('the demo logs an uploaded file name literally', async page => {
    await page.goto(`${origin}/demo.html`)
    await page.waitForFunction(() => document.body.dataset.status === 'pass', null, { timeout: 5000 })
    const name = 'picture <draft>.png'
    await page.locator('#file-circle').setInputFiles({
        name, mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+Av7lWQAAAABJRU5ErkJggg==', 'base64'),
    })
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
    const data = await page.locator('#log .entry').filter({ hasText: 'circle:start' }).locator('.data').textContent()
    assert.equal(JSON.parse(data).name, name)
})

async function mountInteractiveCropper(page) {
    await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const source = document.createElement('canvas')
        source.width = source.height = 100
        const container = document.createElement('div')
        container.id = 'interactive-cropper'
        document.body.append(container)
        const cropper = new Cropper({
            source: source.toDataURL(), container, viewportSize: 100,
            limits: { allowRotation: true },
        })
        await new Promise((resolve, reject) => {
            cropper.once('ready', resolve)
            cropper.once('error', ({ error }) => reject(error))
        })
        window.interactiveCropper = cropper
    })
    return page.locator('#interactive-cropper .oe-cropper-viewport')
}

testInBrowser('horizontal wheel movement leaves zoom and the host event unchanged', async page => {
    const viewport = await mountInteractiveCropper(page)
    await viewport.hover()
    await page.evaluate(() => {
        window.observedWheel = new Promise(resolve => {
            window.interactiveCropper.element.addEventListener('wheel', event => resolve({
                prevented: event.defaultPrevented,
                scale: window.interactiveCropper.getTransform().scale,
            }), { once: true })
        })
    })
    await page.mouse.wheel(80, 0)
    assert.deepEqual(await page.evaluate(() => window.observedWheel), { prevented: false, scale: 1 })
})

testInBrowser('keyboard pan and rotation, pointer capture, and cursor-anchored wheel zoom work in the mounted cropper', async page => {
    const viewport = await mountInteractiveCropper(page)
    const state = () => page.evaluate(() => window.interactiveCropper.getTransform())
    await viewport.focus()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('r')
    assert.deepEqual(await state(), { x: 10, y: 10, scale: 1, rotation: 15 })
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Shift+KeyR')
    assert.deepEqual(await state(), { x: 0, y: 0, scale: 1, rotation: 0 })
    await page.keyboard.press('=')
    const zoomed = await state()
    assert.equal(zoomed.scale, 1.1)
    assert.ok(Math.abs((50 - zoomed.x) / zoomed.scale - 50) < 1e-10)
    assert.ok(Math.abs((50 - zoomed.y) / zoomed.scale - 50) < 1e-10)
    await page.keyboard.press('-')
    assert.ok(Math.abs((await state()).scale - 1) < 1e-10)
    await page.evaluate(() => window.interactiveCropper.reset())

    const box = await viewport.boundingBox()
    await page.mouse.move(box.x + 40, box.y + 40)
    await page.mouse.down()
    await page.mouse.move(box.x + 120, box.y + 55)
    await page.mouse.up()
    assert.deepEqual(await state(), { x: 80, y: 15, scale: 1, rotation: 0 })
    await page.evaluate(() => window.interactiveCropper.reset())

    await page.mouse.move(box.x + 25, box.y + 75)
    await page.mouse.wheel(0, -80)
    await page.waitForFunction(() => window.interactiveCropper.getTransform().scale > 1)
    const { x, y, scale } = await state()
    assert.ok(Math.abs((25 - x) / scale - 25) < 1e-10)
    assert.ok(Math.abs((75 - y) / scale - 75) < 1e-10)
})

testInBrowser('a two-finger pinch keeps the image point at the touch midpoint stable', async page => {
    const viewport = await mountInteractiveCropper(page)
    const box = await viewport.boundingBox()
    const session = await page.context().newCDPSession(page)
    const sendTouch = (type, positions) => session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: positions.map((x, id) => ({ x: box.x + x, y: box.y + 50, id })),
    })
    await sendTouch('touchStart', [40, 60])
    await sendTouch('touchMove', [30, 70])
    await sendTouch('touchEnd', [])
    assert.deepEqual(await page.evaluate(() => window.interactiveCropper.getTransform()), {
        x: -50, y: -50, scale: 2, rotation: 0,
    })
}, { hasTouch: true })

for (const [label, query] of [
    ['dialog lifecycle', ''],
    ['circle crop', '?coreShape=circle'],
    ['rectangle crop', '?coreShape=rectangle'],
    ['free crop', '?coreShape=free'],
]) {
    testInBrowser(label, async page => {
        await page.waitForFunction(() => document.body.dataset.status !== 'running', null, { timeout: 5000 })
        assert.equal(await page.locator('body').getAttribute('data-status'), 'pass',
            await page.locator('#result').textContent())
    }, { query })
}

testInBrowser('a rotated crop matches the viewport when the output scales its axes differently', async page => {
    const pixels = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const source = document.createElement('canvas')
        source.width = source.height = 100
        const paint = source.getContext('2d')
        paint.fillStyle = '#ff0000'
        paint.fillRect(0, 0, 50, 100)
        paint.fillStyle = '#0000ff'
        paint.fillRect(50, 0, 50, 100)

        const cropper = new Cropper({
            source: source.toDataURL(), viewportSize: 100, shape: { type: 'free' },
            output: { width: 80, height: 40, format: 'image/png' },
            limits: { allowRotation: true }, interactions: [],
        })
        try {
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
            // A clockwise quarter turn moves the red left half to the top.
            cropper.setTransform({ x: 100, y: 0, rotation: 90 })
            const image = await createImageBitmap(await cropper.crop())
            const result = document.createElement('canvas')
            result.width = image.width
            result.height = image.height
            const context = result.getContext('2d')
            context.drawImage(image, 0, 0)
            image.close()
            return [[10, 10], [70, 10], [10, 30], [70, 30]].map(([x, y]) =>
                Array.from(context.getImageData(x, y, 1, 1).data))
        } finally {
            cropper.destroy()
        }
    })
    assert.deepEqual(pixels, [
        [255, 0, 0, 255], [255, 0, 0, 255], [0, 0, 255, 255], [0, 0, 255, 255],
    ])
})

testInBrowser('a rectangular export preserves the complete circular preview', async page => {
    const exportResult = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const source = document.createElement('canvas')
        source.width = source.height = 100
        const paint = source.getContext('2d')
        paint.fillStyle = '#ff0000'
        paint.fillRect(0, 0, 30, 100)
        paint.fillStyle = '#0000ff'
        paint.fillRect(30, 0, 40, 100)
        paint.fillStyle = '#00ff00'
        paint.fillRect(70, 0, 30, 100)

        const cropper = new Cropper({
            source: source.toDataURL(), viewportSize: 100, shape: { type: 'circle' },
            output: { width: 80, height: 40, format: 'image/png' }, interactions: [],
        })
        try {
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
            const image = await createImageBitmap(await cropper.crop())
            const result = document.createElement('canvas')
            result.width = image.width
            result.height = image.height
            const context = result.getContext('2d')
            context.drawImage(image, 0, 0)
            image.close()
            return {
                width: result.width,
                height: result.height,
                pixels: [10, 26, 40, 54, 70].map(x => Array.from(context.getImageData(x, 20, 1, 1).data)),
            }
        } finally { cropper.destroy() }
    })
    assert.deepEqual(exportResult, {
        width: 80,
        height: 40,
        pixels: [[0, 0, 0, 255], [255, 0, 0, 255], [0, 0, 255, 255], [0, 255, 0, 255], [0, 0, 0, 255]],
    })
})

testInBrowser('closing nested dialogs out of order restores focus to the original opener', async page => {
    const focused = await page.evaluate(async () => {
        const { CropperDialog } = await import('/src/index.js')
        const source = document.createElement('canvas').toDataURL()
        const opener = document.createElement('button')
        opener.textContent = 'Open cropper'
        document.body.append(opener)
        opener.focus()
        const first = new CropperDialog(source).open()
        try {
            await Promise.resolve()
            const second = new CropperDialog(source).open()
            try {
                await Promise.resolve()
                first.destroy()
                second.cancel()
                await second.result
                return document.activeElement === opener
            } finally { second.destroy() }
        } finally {
            first.destroy()
            opener.remove()
        }
    })
    assert.equal(focused, true)
})

testInBrowser('concurrent crop events describe the frame encoded in each blob', async page => {
    const events = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const source = document.createElement('canvas').toDataURL()
        const cropper = new Cropper({
            source, viewportSize: 100, shape: { type: 'free' },
            output: { width: 10, format: 'image/png' }, interactions: [],
        })
        try {
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
            const transforms = new Map()
            cropper.on('crop', ({ blob, transform }) => transforms.set(blob, transform))

            cropper.setTransform({ x: 5, scale: 1 })
            const first = cropper.crop()
            cropper.setTransform({ x: 15, scale: 2 })
            const second = cropper.crop()
            cropper.setTransform({ x: 25, scale: 3 })
            return (await Promise.all([first, second])).map(blob => {
                const { x, scale } = transforms.get(blob)
                return { x, scale }
            })
        } finally {
            cropper.destroy()
        }
    })
    assert.deepEqual(events, [{ x: 5, scale: 1 }, { x: 15, scale: 2 }])
})

testInBrowser('destroy removes the mounted viewport even when a custom shape throws', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const host = document.createElement('div')
        document.body.append(host)
        let releases = 0
        const cropper = new Cropper({
            source: document.createElement('canvas').toDataURL(), container: host, interactions: [],
            shapeStrategy: {
                renderMask: () => document.createElement('div'),
                getClipRegion: () => ({ type: 'rect', cx: 1, cy: 1, rx: 1, ry: 1 }),
                update() {},
                destroy() { releases++; throw new Error('Custom shape cleanup failed') },
            },
        })
        await new Promise((resolve, reject) => {
            cropper.once('ready', resolve)
            cropper.once('error', ({ error }) => reject(error))
        })
        const mounted = host.contains(cropper.element)
        cropper.destroy()
        cropper.destroy()
        return { mounted, remaining: host.childElementCount, releases }
    })
    assert.deepEqual(result, { mounted: true, remaining: 0, releases: 1 })
})

testInBrowser('destroy during custom mask setup releases the shape without publishing a viewport', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        let probeCalls = 0
        let releases = 0
        const onProbe = () => probeCalls++
        const cropper = new Cropper({
            source: document.createElement('canvas').toDataURL(), interactions: [],
            shapeStrategy: {
                renderMask() {
                    cropper.destroy()
                    window.addEventListener('shape-probe', onProbe)
                    return document.createElement('div')
                },
                getClipRegion: () => ({ type: 'rect', cx: 1, cy: 1, rx: 1, ry: 1 }),
                update() {},
                destroy() {
                    releases++
                    window.removeEventListener('shape-probe', onProbe)
                },
            },
        })
        await new Promise(resolve => cropper.once('destroy', resolve))
        window.dispatchEvent(new Event('shape-probe'))
        return { ready: cropper.ready, element: cropper.element, probeCalls, releases }
    })
    assert.deepEqual(result, { ready: false, element: null, probeCalls: 0, releases: 1 })
})

testInBrowser('a failed interaction attach releases the failing handler and the existing handlers', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const host = document.createElement('div')
        document.body.append(host)
        const calls = []
        const releases = []
        function handler(name, fail = false) {
            const onProbe = () => calls.push(name)
            return {
                enabled: true,
                attach() {
                    window.addEventListener('interaction-probe', onProbe)
                    if (fail) throw new Error('Interaction attachment failed')
                },
                detach() {
                    window.removeEventListener('interaction-probe', onProbe)
                    releases.push(name)
                },
            }
        }
        const cropper = new Cropper({
            source: document.createElement('canvas').toDataURL(), container: host, interactions: [],
            customInteractions: [handler('first'), handler('failing', true)],
        })
        try {
            const error = await new Promise(resolve => cropper.once('error', ({ error }) => resolve(error)))
            window.dispatchEvent(new Event('interaction-probe'))
            return { message: error.message, ready: cropper.ready, mounted: host.childElementCount, calls, releases }
        } finally {
            cropper.destroy()
            host.remove()
        }
    })
    assert.deepEqual(result, {
        message: 'Interaction attachment failed', ready: false, mounted: 0,
        calls: [], releases: ['failing', 'first'],
    })
})

testInBrowser('destroy during interaction attach leaves the cropper closed after attach returns', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const host = document.createElement('div')
        document.body.append(host)
        let handled = 0
        let attachedElement
        let detaches = 0
        let readyEvents = 0
        const onProbe = () => handled++
        const cropper = new Cropper({
            source: document.createElement('canvas').toDataURL(), container: host, interactions: [],
            customInteractions: [{
                enabled: true,
                attach(context) {
                    attachedElement = context.viewportElement
                    context.setTransform({ ...context.getTransform(), x: 7 })
                    attachedElement.addEventListener('interaction-probe', onProbe)
                    this.context = context
                },
                detach() {
                    this.context.viewportElement.removeEventListener('interaction-probe', onProbe)
                    detaches++
                },
            }],
        })
        cropper.once('ready', () => readyEvents++)
        await new Promise(resolve => {
            cropper.on('change', () => cropper.destroy())
            cropper.once('destroy', resolve)
        })
        attachedElement.dispatchEvent(new Event('interaction-probe'))
        const state = {
            ready: cropper.ready, element: cropper.element, mounted: host.childElementCount, handled, detaches, readyEvents,
        }
        host.remove()
        return state
    })
    assert.deepEqual(result, { ready: false, element: null, mounted: 0, handled: 0, detaches: 1, readyEvents: 0 })
})

testInBrowser('a crop requested during initialization rejects until ready', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        let premature
        const cropper = new Cropper({
            source: document.createElement('canvas').toDataURL(), interactions: [],
            output: { width: 10, format: 'image/png' },
            customInteractions: [{
                enabled: true,
                attach() { premature = cropper.crop().then(() => 'exported', error => error.message) },
                detach() {},
            }],
        })
        try {
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
            return { premature: await premature, afterReady: (await cropper.crop()).type }
        } finally { cropper.destroy() }
    })
    assert.deepEqual(result, { premature: 'Image not loaded', afterReady: 'image/png' })
})

testInBrowser('an interaction AbortError still rolls back initialization on an active cropper', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const host = document.createElement('div')
        document.body.append(host)
        let reachedAttach
        const attaching = new Promise(resolve => { reachedAttach = resolve })
        const cropper = new Cropper({
            source: document.createElement('canvas').toDataURL(), container: host, interactions: [],
            customInteractions: [{
                enabled: true,
                attach() {
                    reachedAttach()
                    throw new DOMException('Interaction canceled its setup', 'AbortError')
                },
                detach() {},
            }],
        })
        let errorName = null
        cropper.once('error', ({ error }) => { errorName = error.name })
        try {
            await attaching
            return { errorName, ready: cropper.ready, mounted: host.childElementCount }
        } finally {
            cropper.destroy()
            host.remove()
        }
    })
    assert.deepEqual(result, { errorName: 'AbortError', ready: false, mounted: 0 })
})

testInBrowser('a previously failed image element reports a load error instead of leaving the dialog pending', async page => {
    const result = await page.evaluate(async () => {
        const { CropperDialog } = await import('/src/index.js')
        const image = new Image()
        const failed = new Promise(resolve => image.addEventListener('error', resolve, { once: true }))
        image.src = 'data:image/png;base64,invalid'
        await failed

        const dialog = new CropperDialog(image)
        try {
            dialog.open()
            const result = await Promise.race([
                dialog.result,
                new Promise(resolve => requestAnimationFrame(() => resolve('pending'))),
            ])
            return { result, state: dialog.state, mounted: dialog.element.isConnected }
        } finally {
            dialog.destroy()
        }
    })
    assert.deepEqual(result, { result: null, state: 'closed', mounted: false })
})

testInBrowser('the preview displays the image selected by the source srcset', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 10
        const image = new Image()
        image.src = canvas.toDataURL()
        canvas.width = canvas.height = 20
        image.srcset = `${canvas.toDataURL()} 1x`
        await image.decode()
        const cropper = new Cropper({ source: image, interactions: [] })
        try {
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
            const preview = cropper.element.querySelector('img')
            await preview.decode()
            return { original: image.naturalWidth, preview: preview.naturalWidth }
        } finally {
            cropper.destroy()
        }
    })
    assert.deepEqual(result, { original: 20, preview: 20 })
})

testInBrowser('CropperDialog keeps its full toolbar under strict Trusted Types CSP', async page => {
    await page.route('**/__trusted_cropper__', route => route.fulfill({
        contentType: 'text/html',
        headers: { 'Content-Security-Policy': "require-trusted-types-for 'script'; trusted-types 'none'" },
        body: `<!doctype html><html><head>
          <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>
          <link rel="stylesheet" href="/styles/cropper.css">
          </head><body></body></html>`,
    }))
    await page.goto(origin + '/__trusted_cropper__')
    await page.evaluate(async () => {
        let rejected = false
        try { document.createElement('div').innerHTML = '<b>test</b>' }
        catch (error) { rejected = error instanceof TypeError }
        if (!rejected) throw new Error('Trusted Types fixture is not enforced')
        const { CropperDialog } = await import('/src/index.js')
        const source = document.createElement('canvas')
        source.width = source.height = 128
        const context = source.getContext('2d')
        context.fillStyle = '#123456'
        context.fillRect(0, 0, 128, 128)
        const dialog = new CropperDialog(source.toDataURL(), { limits: { allowRotation: true } })
        window.strictCropperDialog = dialog
        dialog.open()
    })
    try {
        const dialog = page.getByRole('dialog')
        assert.equal(await dialog.locator('.oe-cropper-toolbar button svg').count(), 5)
        await dialog.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await dialog.getByRole('button', { name: 'Rotate left', exact: true }).click()
        await dialog.getByRole('button', { name: 'Reset', exact: true }).click()
        await dialog.getByRole('button', { name: 'Apply', exact: true }).click()
        const result = await page.evaluate(async () => {
            const blob = await window.strictCropperDialog.result
            return { size: blob?.size ?? 0, state: window.strictCropperDialog.state }
        })
        assert.ok(result.size > 0, 'strict document did not produce a cropped image')
        assert.equal(result.state, 'closed')
        assert.equal(await dialog.count(), 0)
    } finally { await page.evaluate(() => window.strictCropperDialog.destroy()) }
})


testInBrowser('iframe croppers use their own DOM realm, modal stack, URLs and canvas', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper, CropperDialog } = await import('/src/index.js')
        const frames = [document.createElement('iframe'), document.createElement('iframe')]
        document.body.append(...frames)
        const [a, b] = frames.map(frame => frame.contentWindow)
        const host = a.document.createElement('div')
        a.document.body.append(host)
        const canvas = a.document.createElement('canvas')
        canvas.width = canvas.height = 64
        canvas.getContext('2d').fillRect(0, 0, 64, 64)
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
        const file = new a.File([blob], 'image.png', { type: 'image/png' })
        const urls = new Set()
        const create = a.URL.createObjectURL.bind(a.URL)
        const revoke = a.URL.revokeObjectURL.bind(a.URL)
        a.URL.createObjectURL = source => {
            const url = create(source)
            urls.add(url)
            return url
        }
        a.URL.revokeObjectURL = url => { urls.delete(url); revoke(url) }
        const cropper = new Cropper({ source: file, container: host, viewportSize: 64,
            output: { width: 32, format: 'image/png' } })
        let first, second
        try {
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
            const ownDom = cropper.element instanceof a.HTMLElement
                && cropper.element.querySelector('img') instanceof a.HTMLImageElement
                && cropper.element.querySelector('.oe-cropper-mask') instanceof a.HTMLElement
            const output = await cropper.crop()
            let rejectedMount = false
            try { cropper.mount(b.document.body) } catch (error) { rejectedMount = error instanceof TypeError }
            cropper.destroy()
            const released = urls.size === 0

            first = new CropperDialog(file, { ownerDocument: a.document })
            second = new CropperDialog(canvas.toDataURL(), { ownerDocument: b.document })
            first.open()
            second.open()
            const ownDialogs = first.element instanceof a.HTMLElement
                && second.element instanceof b.HTMLElement
                && first.element.querySelector('svg') instanceof a.SVGElement
                && !document.querySelector('.oe-cropper-overlay')
            a.document.dispatchEvent(new a.KeyboardEvent('keydown', { key: 'Escape' }))
            const firstClosed = await first.result === null && second.state === 'open'
            b.document.dispatchEvent(new b.KeyboardEvent('keydown', { key: 'Escape' }))
            const secondClosed = await second.result === null
            return { ownDom, cropped: output.size > 0 && output.type === 'image/png',
                rejectedMount, released, ownDialogs, firstClosed, secondClosed,
                allReleased: urls.size === 0 }
        } finally {
            cropper.destroy()
            first?.destroy()
            second?.destroy()
            frames.forEach(frame => frame.remove())
        }
    })
    assert.deepEqual(result, { ownDom: true, cropped: true, rejectedMount: true, released: true,
        ownDialogs: true, firstClosed: true, secondClosed: true, allReleased: true })
})

testInBrowser('a dialog cancelled during connection leaves no modal session', async page => {
    const observation = await page.evaluate(async () => {
        const { CropperDialog } = await import('/src/index.js')
        const source = document.createElement('canvas').toDataURL()
        const dialog = new CropperDialog(source)
        customElements.define('cropper-cancel-on-connect', class extends HTMLElement {
            connectedCallback() { dialog.cancel() }
        })
        dialog.element.append(document.createElement('cropper-cancel-on-connect'))

        let returnedDialog = false
        let error = null
        try {
            returnedDialog = dialog.open() === dialog
        } catch (failure) {
            error = failure.message
        }

        const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
        document.dispatchEvent(tab)
        return {
            returnedDialog,
            error,
            result: await dialog.result,
            state: dialog.state,
            mounted: dialog.element.isConnected,
            tabIntercepted: tab.defaultPrevented,
        }
    })
    assert.deepEqual(observation, {
        returnedDialog: true,
        error: null,
        result: null,
        state: 'closed',
        mounted: false,
        tabIntercepted: false,
    })
})

testInBrowser('a dialog opened again during connection keeps its first container and restores focus', async page => {
    const opening = await page.evaluate(async () => {
        const { CropperDialog } = await import('/src/index.js')
        const opener = document.body.appendChild(document.createElement('button'))
        const firstContainer = document.body.appendChild(document.createElement('section'))
        const secondContainer = document.body.appendChild(document.createElement('section'))
        opener.focus()

        const source = document.createElement('canvas').toDataURL()
        const dialog = new CropperDialog(source)
        let nestedCall = false
        let nestedReturnedDialog = false
        customElements.define('cropper-open-on-connect', class extends HTMLElement {
            connectedCallback() {
                if (nestedCall) return
                nestedCall = true
                this.focus()
                nestedReturnedDialog = dialog.open(secondContainer) === dialog
            }
        })
        const control = document.createElement('cropper-open-on-connect')
        control.tabIndex = 0
        dialog.element.append(control)

        const returnedDialog = dialog.open(firstContainer) === dialog
        window.finishNestedCropperCheck = async () => ({
            result: await dialog.result,
            state: dialog.state,
            focusedOpener: document.activeElement === opener,
            removed: !dialog.element.isConnected,
        })
        return {
            returnedDialog,
            nestedReturnedDialog,
            firstContainerOwnsDialog: dialog.element.parentElement === firstContainer,
        }
    })
    await page.keyboard.press('Escape')
    const closing = await page.evaluate(() => window.finishNestedCropperCheck())
    assert.deepEqual({ ...opening, ...closing }, {
        returnedDialog: true,
        nestedReturnedDialog: true,
        firstContainerOwnsDialog: true,
        result: null,
        state: 'closed',
        focusedOpener: true,
        removed: true,
    })
})

testInBrowser('a dialog opened by a connecting dialog receives focus and closes first', async page => {
    await page.evaluate(async () => {
        const { CropperDialog } = await import('/src/index.js')
        const opener = document.body.appendChild(document.createElement('button'))
        opener.focus()

        const source = document.createElement('canvas').toDataURL()
        const first = new CropperDialog(source)
        const second = new CropperDialog(source)
        customElements.define('cropper-open-second-on-connect', class extends HTMLElement {
            connectedCallback() { second.open() }
        })
        first.element.append(document.createElement('cropper-open-second-on-connect'))
        first.open()

        window.readCropperStack = () => ({
            first: first.state,
            second: second.state,
            focus: second.element.contains(document.activeElement) ? 'second'
                : first.element.contains(document.activeElement) ? 'first'
                    : document.activeElement === opener ? 'opener' : 'elsewhere',
        })
    })
    const before = await page.evaluate(() => window.readCropperStack())
    await page.keyboard.press('Escape')
    const afterFirst = await page.evaluate(() => window.readCropperStack())
    await page.keyboard.press('Escape')
    const afterSecond = await page.evaluate(() => window.readCropperStack())

    assert.deepEqual({ before, afterFirst, afterSecond }, {
        before: { first: 'open', second: 'open', focus: 'second' },
        afterFirst: { first: 'open', second: 'closed', focus: 'first' },
        afterSecond: { first: 'closed', second: 'closed', focus: 'opener' },
    })
})
