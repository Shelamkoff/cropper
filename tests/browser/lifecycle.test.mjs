import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const eventBusEntry = import.meta.resolve('@shelamkoff/event-bus')

async function routeEventBus(page) {
    // Serve only the two installed modules used by the fixture. A hoisted
    // dependency can live outside the demo server's document root.
    for (const name of ['index.js', 'src/EventBus.js']) {
        const path = fileURLToPath(new URL(name, eventBusEntry))
        await page.route(`${origin}/node_modules/@shelamkoff/event-bus/dist/${name}`, route =>
            route.fulfill({ path, contentType: 'text/javascript' }))
    }
}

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
            await routeEventBus(page)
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

async function mountInteractiveCropper(page, output, modulePath = '/src/index.js') {
    await page.evaluate(async ({ output, modulePath }) => {
        const { Cropper } = await import(modulePath)
        const source = document.createElement('canvas')
        source.width = source.height = 100
        const container = document.createElement('div')
        container.id = 'interactive-cropper'
        document.body.append(container)
        const cropper = new Cropper({
            source: source.toDataURL(), container, viewportSize: 100, output,
            limits: { allowRotation: true },
        })
        await new Promise((resolve, reject) => {
            cropper.once('ready', resolve)
            cropper.once('error', ({ error }) => reject(error))
        })
        window.interactiveCropper = cropper
    }, { output, modulePath })
    return page.locator('#interactive-cropper .oe-cropper-viewport')
}

testInBrowser('reset emits change only when it restores a different transform', async page => {
    await mountInteractiveCropper(page)
    const changes = await page.evaluate(() => {
        const cropper = window.interactiveCropper
        const changed = []
        cropper.on('change', ({ transform }) => changed.push(transform))
        cropper.reset()
        cropper.setTransform({ x: 4, scale: 2 })
        cropper.reset()
        cropper.reset()
        cropper.destroy()
        return changed
    })
    assert.deepEqual(changes, [
        { x: 4, y: 0, scale: 2, rotation: 0 },
        { x: 0, y: 0, scale: 1, rotation: 0 },
    ])
})

testInBrowser('responsive remapping notifies change listeners when the public transform changes', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const source = document.createElement('canvas')
        source.width = 400
        source.height = 200
        const cropper = new Cropper({
            source: source.toDataURL(), container: document.body, viewportSize: 200,
            output: { width: 32, format: 'image/png' },
        })
        try {
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
            const viewport = cropper.element
            const image = viewport.querySelector('img')
            const changes = []
            cropper.on('change', ({ transform }) => changes.push(transform))
            cropper.setTransform({ x: 20, y: 60 })
            const settleLayout = () => new Promise(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(resolve)))
            viewport.style.width = '400px'
            await settleLayout()
            const current = cropper.getTransform()
            const preview = new DOMMatrix(getComputedStyle(image).transform)
            let cropped
            cropper.once('crop', ({ transform }) => { cropped = transform })
            const blob = await cropper.crop()
            const resizeChanges = [...changes]

            // A proportional resize of a fitted image changes its width, not its transform.
            cropper.reset()
            changes.length = 0
            viewport.style.width = '200px'
            viewport.style.height = '100px'
            await settleLayout()
            return { current, resizeChanges, preview: [preview.e, preview.f], cropped,
                format: blob.type, fittedWidth: image.width, fittedChanges: changes }
        } finally { cropper.destroy() }
    })
    const before = { x: 20, y: 60, scale: 1, rotation: 0 }
    const after = { x: 40, y: 20, scale: 1, rotation: 0 }
    assert.deepEqual(result.current, after)
    assert.deepEqual(result.resizeChanges, [before, after])
    assert.deepEqual(result.preview, [after.x, after.y])
    assert.deepEqual(result.cropped, after)
    assert.equal(result.format, 'image/png')
    assert.equal(result.fittedWidth, 200)
    assert.deepEqual(result.fittedChanges, [])
})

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

testInBrowser('a drag ends when another element takes pointer capture and a new drag can start', async page => {
    const viewport = await mountInteractiveCropper(page)
    const state = () => page.evaluate(() => window.interactiveCropper.getTransform())
    const { x, y } = await viewport.boundingBox()
    await page.mouse.move(x + 25, y + 25)
    await page.mouse.down()
    await viewport.evaluate(el => {
        el.addEventListener('pointermove', event => document.body.setPointerCapture(event.pointerId), { once: true })
    })
    await page.mouse.move(x + 30, y + 35)
    await page.mouse.move(x + 40, y + 40)
    await page.mouse.up()
    await page.mouse.move(x + 50, y + 50)
    assert.deepEqual(await state(), { x: 5, y: 10, scale: 1, rotation: 0 })
    await page.mouse.down()
    await page.mouse.move(x + 45, y + 40)
    await page.mouse.up()
    assert.deepEqual(await state(), { x: 0, y: 0, scale: 1, rotation: 0 })
})

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`releasing a pen tip during a barrel-button chord stops native panning (${modulePath})`, async page => {
        const viewport = await mountInteractiveCropper(page, undefined, modulePath)
        const { x, y } = await viewport.boundingBox()
        await viewport.evaluate(el => {
            window.penEvents = []
            for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
                el.addEventListener(type, event => {
                    if (event.pointerType === 'pen') window.penEvents.push([event.type, event.buttons, event.isTrusted])
                })
            }
        })
        const session = await page.context().newCDPSession(page)
        const send = (type, dx, button, buttons) => session.send('Input.dispatchMouseEvent', {
            type, x: x + dx, y: y + 50, button, buttons, pointerType: 'pen',
            force: buttons & 1 ? 0.6 : 0,
        })
        const read = () => page.evaluate(() => window.interactiveCropper.getTransform())
        try {
            await send('mousePressed', 30, 'left', 1)
            await send('mouseMoved', 40, 'none', 1)
            await send('mousePressed', 40, 'right', 3)
            await send('mouseMoved', 45, 'none', 3)
            const contact = await read()
            assert.deepEqual(contact, { x: 15, y: 0, scale: 1, rotation: 0 })
            await send('mouseReleased', 45, 'left', 2)
            await send('mouseMoved', 70, 'none', 2)
            const after = await read()
            const events = await page.evaluate(() => window.penEvents)
            assert.ok(events.some(([type, buttons, trusted]) => type === 'pointermove' && buttons === 2 && trusted), JSON.stringify(events))
            assert.ok(events.every(([, , trusted]) => trusted))
            assert.deepEqual(after, contact)
            await send('mouseReleased', 70, 'right', 0)
            await send('mousePressed', 70, 'left', 1)
            await send('mouseMoved', 80, 'none', 1)
            await send('mouseReleased', 80, 'left', 0)
            assert.deepEqual(await read(), { x: 25, y: 0, scale: 1, rotation: 0 })
        } finally { await session.detach() }
    })
}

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

for (const scenario of [
    { width: 800, height: 800, expectedViewport: [360, 360] },
    { width: 390, height: 844, expectedViewport: [334, 360] },
    { width: 844, height: 390, constrained: true },
    { width: 568, height: 320, constrained: true, rtl: true },
    { width: 640, height: 480, constrained: true },
    { width: 568, height: 320, constrained: true, toolbar: false, cancel: true },
    { width: 568, height: 200, constrained: true, scroll: true },
    { width: 800, height: 800, viewportSize: 24, expectedViewport: [24, 24] },
]) {
    testInBrowser(`responsive modal controls and crop remain reachable at ${scenario.width}x${scenario.height}${scenario.rtl ? ' RTL' : ''}${scenario.toolbar === false ? ' without toolbar' : ''}${scenario.viewportSize ? ' with small crop' : ''}`, async page => {
        await page.setViewportSize({ width: scenario.width, height: scenario.height })
        await page.evaluate(async scenario => {
            const { CropperDialog } = await import('/src/index.js')
            document.documentElement.dir = scenario.rtl ? 'rtl' : 'ltr'
            const opener = document.createElement('button')
            opener.textContent = 'Open cropper'
            document.body.append(opener)
            opener.focus()
            if (scenario.scroll) {
                document.body.style.minHeight = '900px'
                window.scrollTo(0, 120)
            }
            const source = document.createElement('canvas')
            source.width = 400
            source.height = 300
            const paint = source.getContext('2d')
            paint.fillStyle = '#28ab51'
            paint.fillRect(0, 0, 400, 300)
            const probe = { opener, maskSize: null, clipSize: null, dialog: null }
            probe.dialog = new CropperDialog(source.toDataURL(), {
                viewportSize: scenario.viewportSize ?? 360,
                toolbar: scenario.toolbar,
                limits: { allowRotation: true },
                output: { width: 32, height: 24, format: 'image/png' },
                shapeStrategy: {
                    renderMask(size, ownerDocument) {
                        this.update(size)
                        return ownerDocument.createElement('div')
                    },
                    update(size) { probe.maskSize = { ...size } },
                    getClipRegion(size) {
                        probe.clipSize = { ...size }
                        return { type: 'rect', cx: size.width / 2, cy: size.height / 2,
                            rx: size.width / 4, ry: size.height / 4 }
                    },
                    destroy() {},
                },
            }).open()
            window.responsiveModalProbe = probe
        }, scenario)
        const confirm = page.locator('.oe-cropper-btn--confirm')
        await page.waitForFunction(() => !document.querySelector('.oe-cropper-btn--confirm').disabled)
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const layout = () => page.evaluate(() => {
            const { dialog, maskSize } = window.responsiveModalProbe
            const root = dialog.element.querySelector('.oe-cropper-dialog')
            const viewport = root.querySelector('.oe-cropper-viewport')
            const image = viewport.querySelector('img')
            const r = root.getBoundingClientRect()
            const controls = [...root.querySelectorAll('button:not(:disabled), input:not(:disabled)')].map(control => {
                const rect = control.getBoundingClientRect()
                const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
                return { name: control.title || control.textContent || control.getAttribute('aria-label'),
                    hit: control.contains(document.elementFromPoint(x, y)),
                    inside: rect.left >= r.left && rect.right <= r.right && rect.top >= r.top && rect.bottom <= r.bottom }
            })
            return { root: { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom },
                viewport: [viewport.getBoundingClientRect().width, viewport.getBoundingClientRect().height], maskSize,
                image: [parseFloat(getComputedStyle(image).width), parseFloat(getComputedStyle(image).height)],
                scrollable: root.scrollHeight > root.clientHeight, controls }
        })
        const initial = await layout()
        assert.ok(initial.root.x >= 0 && initial.root.y >= 0 && initial.root.right <= scenario.width && initial.root.bottom <= scenario.height, initial)
        assert.ok(initial.viewport[0] > 0 && initial.viewport[1] > 0, 'crop viewport must remain usable')
        if (scenario.expectedViewport) assert.deepEqual(initial.viewport, scenario.expectedViewport)
        if (scenario.constrained) assert.ok(initial.viewport[1] < 360, 'responsive viewport should fit the constrained height')
        assert.deepEqual(initial.maskSize, { width: initial.viewport[0], height: initial.viewport[1] })
        const fit = Math.min(initial.viewport[0] / 400, initial.viewport[1] / 300)
        assert.ok(Math.abs(initial.image[0] - 400 * fit) < .04 && Math.abs(initial.image[1] - 300 * fit) < .04, initial)
        if (scenario.scroll) {
            assert.equal(initial.scrollable, true)
            const focus = () => page.evaluate(() => {
                const target = document.activeElement
                const box = target.getBoundingClientRect()
                return { confirm: target.classList.contains('oe-cropper-btn--confirm'),
                    viewport: target.classList.contains('oe-cropper-viewport'),
                    visible: target.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
                    pageScroll: window.scrollY }
            })
            await page.locator('.oe-cropper-viewport').evaluate(viewport => viewport.focus({ preventScroll: true }))
            const beforeFocus = await focus()
            assert.equal(beforeFocus.viewport, true)
            assert.equal(beforeFocus.visible, true)
            await page.keyboard.press('Shift+Tab')
            assert.deepEqual(await focus(), { confirm: true, viewport: false, visible: true, pageScroll: beforeFocus.pageScroll })
            await page.keyboard.press('Tab')
            assert.deepEqual(await focus(), { confirm: false, viewport: true, visible: true, pageScroll: beforeFocus.pageScroll })
            // Scroll the dialog itself through its padding, not the zoom surface.
            await page.mouse.move(initial.root.x + 3, initial.root.y + 3)
            await page.mouse.wheel(0, 1000)
            await page.waitForFunction(() => {
                const dialog = document.querySelector('.oe-cropper-dialog')
                return dialog.scrollTop >= dialog.scrollHeight - dialog.clientHeight - 1
            })
        } else {
            assert.equal(initial.scrollable, false)
            assert.ok(initial.controls.every(control => control.hit && control.inside), initial)
        }
        const target = scenario.cancel ? page.locator('.oe-cropper-btn--cancel') : confirm
        const box = await target.boundingBox()
        assert.ok(box)
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        assert.equal(await target.evaluate((button, point) => button.contains(document.elementFromPoint(point.x, point.y)), point), true)
        await page.mouse.click(point.x, point.y)
        const result = await page.evaluate(async () => {
            const { dialog, opener, clipSize } = window.responsiveModalProbe
            const blob = await dialog.result
            if (!blob) return { closed: dialog.state === 'closed', result: null, restored: document.activeElement === opener }
            const bitmap = await createImageBitmap(blob)
            const canvas = document.createElement('canvas')
            canvas.width = bitmap.width
            canvas.height = bitmap.height
            const context = canvas.getContext('2d')
            context.drawImage(bitmap, 0, 0)
            bitmap.close()
            return { closed: dialog.state === 'closed', result: blob.type,
                size: [canvas.width, canvas.height], pixel: Array.from(context.getImageData(16, 12, 1, 1).data),
                clipSize, restored: document.activeElement === opener }
        })
        if (scenario.cancel) assert.deepEqual(result, { closed: true, result: null, restored: true })
        else assert.deepEqual(result, { closed: true, result: 'image/png', size: [32, 24], pixel: [40, 171, 81, 255],
            clipSize: { width: initial.viewport[0], height: initial.viewport[1] }, restored: true })
    })
}

testInBrowser('a dialog in a shadow root cycles its controls and restores the opener on Escape', async page => {
    await page.evaluate(async () => {
        const { CropperDialog } = await import('/src/index.js')
        const host = document.createElement('section')
        host.id = 'cropper-host'
        document.body.append(host)
        const shadow = host.attachShadow({ mode: 'open' })
        const opener = document.createElement('button')
        opener.textContent = 'Open'
        const container = document.createElement('div')
        shadow.append(opener, container)
        opener.focus()
        new CropperDialog(document.createElement('canvas').toDataURL(), { toolbar: false }).open(container)
    })
    await page.locator('.oe-cropper-btn--confirm:enabled').waitFor()
    const focused = () => page.evaluate(() => {
        const active = document.querySelector('#cropper-host').shadowRoot.activeElement
        return active?.classList.contains('oe-cropper-viewport') ? 'viewport' : active?.textContent
    })
    for (const [key, expected] of [['Tab', 'viewport'], ['Tab', 'Cancel'], ['Tab', 'Apply'],
        ['Tab', 'viewport'], ['Shift+Tab', 'Apply'], ['Escape', 'Open']]) {
        await page.keyboard.press(key)
        assert.equal(await focused(), expected)
    }
    assert.equal(await page.getByRole('dialog').count(), 0)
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

testInBrowser('invalid output colors are rejected instead of silently filling the crop black', async page => {
    const errors = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const source = document.createElement('canvas').toDataURL()
        return ['not-a-color', 'inherit', 'var(--missing)', 'transparent', 'rgba(255, 0, 0, .5)', '#000'].map(fillColor => {
            try {
                new Cropper({ source, output: { fillColor } }).destroy()
                return null
            } catch (error) { return error.name }
        })
    })
    assert.deepEqual(errors, ['TypeError', 'TypeError', 'TypeError', null, null, null])
})

testInBrowser('the standalone renderer rejects invalid fill colors and honors transparent and black fills', async page => {
    const output = await page.evaluate(async () => {
        const { Renderer, TransformState } = await import('/src/index.js')
        const renderer = new Renderer()
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 16
        const image = new Image()
        image.src = canvas.toDataURL()
        await image.decode()
        const ctx = canvas.getContext('2d')
        return Promise.all(['not-a-color', 'transparent', '#000'].map(async fillColor => {
            const result = await renderer.render({
                image, transform: new TransformState(), fitScale: 1,
                clipRegion: { type: 'circle', cx: 8, cy: 8, rx: 8, ry: 8 },
                outputConfig: { width: 16, format: 'image/png', fillColor },
            }).catch(error => error.name)
            if (typeof result === 'string') return result
            const bitmap = await createImageBitmap(result)
            ctx.clearRect(0, 0, 16, 16)
            ctx.drawImage(bitmap, 0, 0)
            bitmap.close()
            return [...ctx.getImageData(0, 0, 1, 1).data]
        }))
    })
    assert.deepEqual(output, ['TypeError', [0, 0, 0, 0], [0, 0, 0, 255]])
})

testInBrowser('a rejected export emits its error once and no crop event', async page => {
    await mountInteractiveCropper(page, { width: 16_385, height: 1 })
    const result = await page.evaluate(async () => {
        const cropper = window.interactiveCropper
        const errors = []
        let crops = 0
        cropper.on('error', ({ error }) => errors.push(error))
        cropper.on('crop', () => crops++)
        const rejection = await cropper.crop().catch(error => error)
        cropper.destroy()
        return { rejected: rejection instanceof RangeError, errors: errors.length, same: errors[0] === rejection, crops }
    })
    assert.deepEqual(result, { rejected: true, errors: 1, same: true, crops: 0 })
})

testInBrowser('malformed supplied shape strategies fail instead of silently selecting the built-in mask', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper, CropperDialog } = await import('/src/index.js')
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 24
        const context = canvas.getContext('2d')
        context.fillStyle = '#ff0000'
        context.fillRect(0, 0, 12, 24)
        context.fillStyle = '#00ff00'
        context.fillRect(12, 0, 12, 24)
        const source = canvas.toDataURL()
        const options = { shape: { type: 'rectangle', aspectRatio: 2 }, viewportSize: 24,
            output: { width: 8, format: 'image/png' }, interactions: [] }
        const failures = []
        const opener = document.createElement('button')
        document.body.append(opener)
        opener.focus()
        for (const shapeStrategy of [null, false, 0, '', NaN, {}]) {
            let cropper, inline, modal
            try {
                cropper = new Cropper({ ...options, source, shapeStrategy })
                inline = 'accepted'
            } catch (error) { inline = error.name }
            finally { cropper?.destroy() }

            const dialog = new CropperDialog(source, { ...options, shapeStrategy })
            try {
                dialog.open()
                modal = 'accepted'
            } catch (error) { modal = error.name }
            const closed = { state: dialog.state, connected: dialog.element.isConnected,
                focused: document.activeElement === opener }
            dialog.destroy()
            failures.push({ inline, modal, closed, result: await dialog.result })
        }
        let renders = 0, updates = 0, clips = 0, destroys = 0
        class CustomShape {
            get renderMask() { return (_size, owner) => {
                renders++
                const mask = owner.createElement('div')
                mask.className = 'custom-crop-mask'
                return mask
            } }
            get getClipRegion() { return () => { clips++; return { type: 'rect', cx: 18, cy: 12, rx: 4, ry: 4 } } }
            get update() { return () => { updates++ } }
            get destroy() { return () => { destroys++ } }
        }
        const controls = []
        for (const extra of [{}, { shapeStrategy: undefined }, { shapeStrategy: new CustomShape() }]) {
            const cropper = new Cropper({ ...options, source, ...extra })
            try {
                await new Promise((resolve, reject) => {
                    cropper.once('ready', resolve)
                    cropper.once('error', ({ error }) => reject(error))
                })
                const bitmap = await createImageBitmap(await cropper.crop())
                const output = document.createElement('canvas')
                output.width = bitmap.width; output.height = bitmap.height
                const ctx = output.getContext('2d')
                ctx.drawImage(bitmap, 0, 0); bitmap.close()
                controls.push({ rectangle: !!cropper.element.querySelector('.oe-cropper-mask--rect'),
                    custom: !!cropper.element.querySelector('.custom-crop-mask'),
                    left: [...ctx.getImageData(1, 4, 1, 1).data] })
            } finally { cropper.destroy() }
        }
        opener.remove()
        return { failures, controls, renders, clips, destroys }
    })
    assert.deepEqual(result.failures, Array(6).fill({ inline: 'TypeError', modal: 'TypeError',
        closed: { state: 'destroyed', connected: false, focused: true }, result: null }))
    assert.deepEqual(result.controls, [
        { rectangle: true, custom: false, left: [255, 0, 0, 255] },
        { rectangle: true, custom: false, left: [255, 0, 0, 255] },
        { rectangle: false, custom: true, left: [0, 255, 0, 255] },
    ])
    assert.deepEqual({ renders: result.renders, clips: result.clips, destroys: result.destroys }, { renders: 1, clips: 1, destroys: 1 })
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

testInBrowser('decoded images remain usable after the caller revokes the blob URL and reuses the element', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 8
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = 'red'
        ctx.fillRect(0, 0, 8, 8)
        const source = new Image()
        const url = URL.createObjectURL(await new Promise(resolve => canvas.toBlob(resolve)))
        source.src = url
        try { await source.decode() } finally { URL.revokeObjectURL(url) }

        const cropper = new Cropper({ source, viewportSize: 8, output: { width: 8, format: 'image/png' } })
        try {
            const ready = new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
            ctx.fillStyle = 'blue'
            ctx.fillRect(0, 0, 8, 8)
            source.src = canvas.toDataURL()
            await Promise.all([ready, source.decode()])
            const preview = cropper.element.querySelector('img')
            const output = await createImageBitmap(await cropper.crop())
            const sample = image => {
                ctx.drawImage(image, 0, 0)
                return [...ctx.getImageData(4, 4, 1, 1).data]
            }
            try {
                return { source: sample(source), preview: sample(preview), output: sample(output) }
            } finally { output.close() }
        } finally { cropper.destroy() }
    })
    assert.deepEqual(result, {
        source: [0, 0, 255, 255], preview: [255, 0, 0, 255], output: [255, 0, 0, 255],
    })
})

testInBrowser('reusing the source image leaves the preview and exported pixels unchanged', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 8
        const ctx = canvas.getContext('2d')
        const source = new Image()
        const load = async color => {
            ctx.fillStyle = color
            ctx.fillRect(0, 0, 8, 8)
            source.src = canvas.toDataURL()
            await source.decode()
        }
        const sample = image => {
            ctx.drawImage(image, 0, 0)
            return [...ctx.getImageData(4, 4, 1, 1).data]
        }
        await load('red')
        const cropper = new Cropper({ source, viewportSize: 8, output: { width: 8, format: 'image/png' } })
        try {
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
            await load('blue')
            const preview = cropper.element.querySelector('img')
            const bitmap = await createImageBitmap(await cropper.crop())
            try {
                return { source: sample(source), preview: sample(preview), output: sample(bitmap) }
            } finally { bitmap.close() }
        } finally { cropper.destroy() }
    })
    assert.deepEqual(result, {
        source: [0, 0, 255, 255], preview: [255, 0, 0, 255], output: [255, 0, 0, 255],
    })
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

testInBrowser('destroy releases other interactions and the viewport when error reporting throws', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const host = document.createElement('div')
        document.body.append(host)
        let handled = 0
        let destroyed = 0
        const handle = () => handled++
        const cropper = new Cropper({
            source: document.createElement('canvas').toDataURL(), container: host, interactions: [],
            customInteractions: [{
                enabled: true,
                attach() { host.addEventListener('probe', handle) },
                detach() { host.removeEventListener('probe', handle) },
            }, {
                enabled: true,
                attach() {},
                detach() { throw new Error('Interaction cleanup failed') },
            }],
        })
        await new Promise((resolve, reject) => {
            cropper.once('ready', resolve)
            cropper.once('error', ({ error }) => reject(error))
        })
        cropper.on('destroy', () => destroyed++)
        const mounted = host.contains(cropper.element)
        const original = console.error
        let thrown = null
        console.error = () => { throw new Error('Host console adapter failed') }
        try {
            cropper.destroy()
        } catch (error) {
            thrown = error.message
        } finally {
            console.error = original
        }
        cropper.destroy()
        host.dispatchEvent(new Event('probe'))
        const state = {
            mounted, thrown, ready: cropper.ready, elementReleased: cropper.element === null,
            remaining: host.childElementCount, handled, destroyed,
        }
        host.remove()
        return state
    })
    assert.deepEqual(result, {
        mounted: true, thrown: null, ready: false, elementReleased: true, remaining: 0, handled: 0, destroyed: 1,
    })
})

testInBrowser('a failed interaction keeps its initialization error when cleanup reporting throws', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const host = document.createElement('div')
        document.body.append(host)
        let handled = 0
        const handle = () => handled++
        const cropper = new Cropper({
            source: document.createElement('canvas').toDataURL(), container: host, interactions: [],
            customInteractions: [{
                enabled: true,
                attach() { host.addEventListener('probe', handle) },
                detach() { host.removeEventListener('probe', handle) },
            }, {
                enabled: true,
                attach() { throw new Error('Interaction attachment failed') },
                detach() { throw new Error('Interaction cleanup failed') },
            }],
        })
        const original = console.error
        console.error = () => { throw new Error('Host console adapter failed') }
        try {
            const error = await new Promise(resolve => cropper.once('error', event => resolve(event.error)))
            host.dispatchEvent(new Event('probe'))
            return { message: error.message, ready: cropper.ready, remaining: host.childElementCount, handled }
        } finally {
            console.error = original
            cropper.destroy()
            host.remove()
        }
    })
    assert.deepEqual(result, {
        message: 'Interaction attachment failed', ready: false, remaining: 0, handled: 0,
    })
})

testInBrowser('closing the upper modal restores the exact focused control and the Tab sequence', async page => {
    await page.evaluate(async () => {
        const { CropperDialog } = await import('/src/index.js')
        const source = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%224%22 height=%224%22/%3E'
        const trigger = document.createElement('button')
        trigger.textContent = 'Open cropper'
        document.body.append(trigger)
        trigger.focus()
        const first = new CropperDialog(source, { title: 'Parent cropper' }).open()
        window.focusStack = { first, source, CropperDialog, trigger }
    })
    const parent = page.getByRole('dialog', { name: 'Parent cropper' })
    const cancel = parent.getByRole('button', { name: 'Cancel' })
    const apply = parent.getByRole('button', { name: 'Apply' })
    await page.waitForFunction(() => !document.querySelector('.oe-cropper-btn--confirm').disabled)
    for (let index = 0; index < 12; index++) {
        if (await cancel.evaluate(element => element === document.activeElement)) break
        await page.keyboard.press('Tab')
    }
    assert.ok(await cancel.evaluate(element => element === document.activeElement))

    await page.evaluate(() => {
        const { source, CropperDialog } = window.focusStack
        window.focusStack.second = new CropperDialog(source, { title: 'Child cropper' }).open()
    })
    await page.getByRole('dialog', { name: 'Child cropper' }).waitFor()
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.focusStack.second.result)
    assert.equal(await cancel.evaluate(element => element === document.activeElement), true)
    await page.keyboard.press('Tab')
    assert.equal(await apply.evaluate(element => element === document.activeElement), true)
    await page.keyboard.press('Shift+Tab')
    assert.equal(await cancel.evaluate(element => element === document.activeElement), true)
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.focusStack.first.result)
    assert.equal(await page.getByRole('button', { name: 'Open cropper' }).evaluate(element => element === document.activeElement), true)
})


testInBrowser('keyboard crop areas have a meaningful default or localized accessible name', async page => {
    await page.evaluate(async () => {
        const { Cropper, CropperDialog } = await import('/src/index.js')
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 100
        const source = canvas.toDataURL()
        const before = document.createElement('button')
        before.id = 'crop-before'
        before.textContent = 'Before crop areas'
        document.body.append(before)
        window.namedCroppers = []
        for (const locale of [undefined, { viewportLabel: 'Área de recorte' }, { viewportLabel: '   ' }]) {
            const host = document.createElement('div')
            document.body.append(host)
            const cropper = new Cropper({ source, container: host, viewportSize: 100, locale })
            window.namedCroppers.push(cropper)
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
        }
        const after = document.createElement('button')
        after.id = 'crop-after'
        after.textContent = 'After crop areas'
        document.body.append(after)
        window.openNamedDialog = () => {
            window.namedDialog = new CropperDialog(source, {
                toolbar: false, viewportSize: 100, locale: { viewportLabel: 'Dialog image crop area' },
            }).open()
        }
    })
    const defaultGroups = page.getByRole('group', { name: 'Image crop area', exact: true })
    const localized = page.getByRole('group', { name: 'Área de recorte', exact: true })
    try {
        assert.equal(await defaultGroups.count(), 2, 'The default and blank-label crop areas must have a name')
        assert.equal(await localized.count(), 1)
        await page.locator('#crop-before').focus()
        await page.keyboard.press('Tab')
        assert.equal(await defaultGroups.first().evaluate(el => document.activeElement === el), true)
        await page.keyboard.press('ArrowRight')
        assert.equal(await page.evaluate(() => window.namedCroppers[0].getTransform().x), 10)
        await page.keyboard.press('Tab')
        assert.equal(await localized.evaluate(el => document.activeElement === el), true)
        await page.keyboard.press('ArrowDown')
        assert.equal(await page.evaluate(() => window.namedCroppers[1].getTransform().y), 10)
        await page.keyboard.press('Tab')
        assert.equal(await defaultGroups.last().evaluate(el => document.activeElement === el), true)
        await page.keyboard.press('Tab')
        assert.equal(await page.locator('#crop-after').evaluate(el => document.activeElement === el), true)
        await page.evaluate(() => window.openNamedDialog())
        await page.locator('.oe-cropper-btn--confirm:enabled').waitFor()
        const modalArea = page.getByRole('dialog').getByRole('group', { name: 'Dialog image crop area', exact: true })
        assert.equal(await modalArea.count(), 1)
        await page.keyboard.press('Tab')
        assert.equal(await modalArea.evaluate(el => document.activeElement === el), true)
        await page.keyboard.press('Escape')
        assert.equal(await page.evaluate(() => window.namedDialog.result), null)
        assert.equal(await page.locator('#crop-after').evaluate(el => document.activeElement === el), true)
    } finally {
        await page.evaluate(() => { window.namedDialog?.destroy(); window.namedCroppers.forEach(cropper => cropper.destroy()) })
    }
})

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    for (const frame of [false, true]) {
        testInBrowser(`modal hidden and localized titles retain an accessible name (${modulePath}, frame=${frame})`, async page => {
            const cdp = await page.context().newCDPSession(page)
            const cases = [
                [{}, 'Crop image', 'Crop image'],
                [{ title: 'User picture', locale: { title: 'Фото' } }, 'User picture', 'User picture'],
                [{ locale: { title: 'Фото' } }, 'Фото', 'Фото'],
                [{ title: '' }, null, 'Crop image'],
                [{ title: '', locale: { title: 'Фото' } }, null, 'Фото'],
                [{ locale: { title: '' } }, null, 'Crop image'],
                [{ title: '', locale: { title: '' } }, null, 'Crop image'],
                [{ title: '  ' }, null, 'Crop image'],
                [{ title: ' \t ', locale: { title: 'Фото' } }, null, 'Фото'],
                [{ locale: { title: '\t  ' } }, null, 'Crop image'],
                [{ title: '', locale: { title: ' \u00a0 ' } }, null, 'Crop image'],
                [{ title: '  User picture  ' }, '  User picture  ', 'User picture'],
            ]
            await page.evaluate(async ({ modulePath, frame }) => {
                const { CropperDialog } = await import(modulePath)
                let doc = document
                if (frame) {
                    const iframe = document.createElement('iframe')
                    iframe.id = 'named-dialog-frame'
                    iframe.style.cssText = 'width:640px;height:500px;border:0'
                    document.body.append(iframe)
                    doc = iframe.contentDocument
                    const stylesheet = doc.createElement('link')
                    stylesheet.rel = 'stylesheet'
                    stylesheet.href = modulePath.startsWith('/dist') ? '/dist/styles/cropper.css' : '/styles/cropper.css'
                    const loaded = new Promise((resolve, reject) => {
                        stylesheet.onload = resolve
                        stylesheet.onerror = reject
                    })
                    doc.head.append(stylesheet)
                    await loaded
                }
                const form = doc.createElement('form')
                const opener = doc.createElement('button')
                opener.type = 'button'
                opener.id = 'named-dialog-opener'
                opener.textContent = 'Open cropper'
                form.append(opener)
                doc.body.append(form)
                let submits = 0
                form.addEventListener('submit', event => { submits++; event.preventDefault() })
                const source = doc.createElement('canvas').toDataURL()
                window.dialogNameFixture = {
                    doc, opener,
                    open: options => {
                        opener.focus()
                        window.dialogNameFixture.dialog = new CropperDialog(source, {
                            ownerDocument: doc, viewportSize: 120, toolbar: false, ...options,
                        }).open(form)
                    },
                    get submits() { return submits },
                }
            }, { modulePath, frame })
            const root = frame ? page.frameLocator('#named-dialog-frame') : page
            const accessibleNodes = async () => {
                const tree = await cdp.send('Page.getFrameTree')
                const frameId = frame ? tree.frameTree.childFrames[0].frame.id : tree.frameTree.frame.id
                return (await cdp.send('Accessibility.getFullAXTree', { frameId })).nodes
            }
            try {
                for (const [index, [options, heading, name]] of cases.entries()) {
                    await page.evaluate(options => window.dialogNameFixture.open(options), options)
                    const panel = root.locator('.oe-cropper-dialog')
                    await root.locator('.oe-cropper-btn--confirm:enabled').waitFor()
                    const label = JSON.stringify(options)
                    const markup = await panel.evaluate(panel => {
                        const title = panel.querySelector('.oe-cropper-title')
                        return { title: title?.textContent ?? null, titleId: title?.id ?? null,
                            labelledby: panel.getAttribute('aria-labelledby'), label: panel.getAttribute('aria-label'),
                            focused: panel.ownerDocument.activeElement === panel }
                    })
                    const nativeDialog = (await accessibleNodes()).find(node => !node.ignored && node.role?.value === 'dialog')
                    assert.equal(nativeDialog?.name?.value, name, label + ': native accessibility name')
                    assert.equal(await root.getByRole('dialog', { name, exact: true }).count(), 1, label)
                    assert.equal(markup.title, heading, label)
                    assert.equal(markup.labelledby, markup.titleId, label)
                    assert.equal(markup.label, heading === null ? name : null, label)
                    assert.equal(markup.focused, true, label)
                    await page.keyboard.press('Tab')
                    const viewport = panel.getByRole('group', { name: 'Image crop area', exact: true })
                    assert.equal(await viewport.evaluate(el => el.ownerDocument.activeElement === el), true, label)
                    if (index % 2 === 0) await page.keyboard.press('Escape')
                    else await panel.getByRole('button', { name: 'Cancel', exact: true }).click()
                    const closed = await page.evaluate(async () => {
                        const { dialog, doc, opener, submits } = window.dialogNameFixture
                        const result = await dialog.result
                        return { result, state: dialog.state, focused: doc.activeElement === opener, submits }
                    })
                    assert.deepEqual(closed, { result: null, state: 'closed', focused: true, submits: 0 }, label)
                    assert.equal((await accessibleNodes()).some(node => !node.ignored && node.role?.value === 'dialog'), false, label)
                    await page.evaluate(() => window.dialogNameFixture.dialog.destroy())
                }
            } finally { await page.evaluate(() => window.dialogNameFixture?.dialog?.destroy()) }
        })
    }
}

testInBrowser('custom light and shadow controls own consumed keys while ordinary modal keys still work', async page => {
    for (const shadow of [false, true]) {
        await page.evaluate(async shadow => {
            const { CropperDialog } = await import('/src/index.js')
            const source = document.createElement('canvas').toDataURL()
            const opener = document.createElement('button')
            opener.id = 'key-owner-opener'
            opener.textContent = 'Open cropper'
            document.body.append(opener)
            opener.focus()
            const outer = new CropperDialog(source).open()
            const invoking = outer.element.querySelector('.oe-cropper-btn--cancel')
            invoking.focus()
            window.consumeCustomEscape = true
            const shapeStrategy = {
                renderMask(_size, doc) {
                    const mask = doc.createElement('div')
                    const input = doc.createElement('input')
                    input.setAttribute('aria-label', 'Custom mask input')
                    ;(shadow ? mask.attachShadow({ mode: 'open' }) : mask).append(input)
                    input.addEventListener('keydown', event => {
                        if (window.consumeCustomEscape && event.key === 'Escape') event.preventDefault()
                    })
                    return mask
                },
                getClipRegion({ width, height }) {
                    return { type: 'rect', cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2 }
                },
                update() {},
                destroy() {},
            }
            const inner = new CropperDialog(source, { shapeStrategy }).open()
            window.keyOwner = { outer, inner, invoking, opener }
        }, shadow)
        try {
            const top = page.locator('.oe-cropper-overlay').last()
            const input = top.getByRole('textbox', { name: 'Custom mask input' })
            const last = top.getByRole('button', { name: 'Apply' })
            const viewport = top.locator('.oe-cropper-viewport')
            await input.waitFor()
            await last.waitFor({ state: 'visible' })
            await page.waitForFunction(() => !window.keyOwner.inner.element.querySelector('.oe-cropper-btn--confirm').disabled)
            await input.focus()
            await page.keyboard.press('Escape')
            assert.equal(await page.evaluate(() => window.keyOwner.inner.state), 'open')
            assert.ok(await input.evaluate(el => el.matches(':focus')))

            await last.focus()
            await last.evaluate(el => el.addEventListener('keydown', event => {
                if (event.key === 'Tab') event.preventDefault()
            }, { once: true }))
            await page.keyboard.press('Tab')
            assert.ok(await last.evaluate(el => el.matches(':focus')), 'a consumed Tab moved focus')
            await page.keyboard.press('Tab')
            assert.ok(await viewport.evaluate(el => el.matches(':focus')), 'ordinary Tab did not wrap')

            await input.focus()
            await page.evaluate(() => { window.consumeCustomEscape = false })
            await page.keyboard.press('Escape')
            await page.waitForFunction(() => window.keyOwner.inner.state === 'closed'
                && document.activeElement === window.keyOwner.invoking)
            assert.equal(await page.evaluate(() => window.keyOwner.outer.state), 'open')
            await page.keyboard.press('Escape')
            await page.waitForFunction(() => window.keyOwner.outer.state === 'closed'
                && document.activeElement === window.keyOwner.opener)
        } finally {
            await page.evaluate(() => {
                window.keyOwner.inner.destroy()
                window.keyOwner.outer.destroy()
                window.keyOwner.opener.remove()
            })
        }
    }
})

testInBrowser('owner cancellation during deferred dialog setup releases the local cropper and its Blob URL', async page => {
    const receipts = await page.evaluate(async () => {
        const { CropperDialog } = await import('/src/index.js')
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 32
        const source = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
        const active = new Set()
        const create = URL.createObjectURL
        const revoke = URL.revokeObjectURL
        URL.createObjectURL = function(blob) {
            const url = create.call(this, blob)
            active.add(url)
            return url
        }
        URL.revokeObjectURL = function(url) {
            active.delete(url)
            return revoke.call(this, url)
        }
        const results = []
        try {
            for (const action of ['none', 'abort', 'cancel', 'destroy']) {
                const owner = new AbortController()
                const opener = document.createElement('button')
                document.body.append(opener)
                opener.focus()
                const before = active.size
                let reads = 0, renders = 0, releases = 0
                let dialog
                try {
                    dialog = new CropperDialog(source, {
                        signal: owner.signal, toolbar: false, interactions: [],
                        viewportSize: {
                            get width() {
                                reads++
                                if (action === 'abort') owner.abort()
                                if (action === 'cancel') dialog.cancel()
                                if (action === 'destroy') dialog.destroy()
                                return 32
                            },
                            height: 32,
                        },
                        shapeStrategy: {
                            renderMask(_size, ownerDocument) { renders++; return ownerDocument.createElement('div') },
                            getClipRegion() { return { type: 'rect', cx: 16, cy: 16, rx: 16, ry: 16 } },
                            update() {},
                            destroy() { releases++ },
                        },
                    })
                    dialog.open()
                    if (action === 'none') {
                        const deadline = performance.now() + 3000
                        while (dialog.element.querySelector('.oe-cropper-btn--confirm').disabled) {
                            if (performance.now() > deadline) throw new Error('dialog readiness timeout')
                            await new Promise(resolve => requestAnimationFrame(resolve))
                        }
                        dialog.cancel()
                    }
                    const cancelled = await dialog.result === null
                    const state = dialog.state
                    // The retired cropper must release its URL before any deferred decode task.
                    const pendingUrls = active.size - before
                    await new Promise(resolve => setTimeout(resolve, 50))
                    dialog.destroy()
                    results.push({ action, cancelled, state, pendingUrls, reads, renders, releases,
                        remainingUrls: active.size - before,
                        viewport: !!dialog.element.querySelector('.oe-cropper-viewport'),
                        mounted: dialog.element.isConnected, restored: document.activeElement === opener })
                } finally {
                    dialog?.destroy()
                    opener.remove()
                }
            }
        } finally {
            for (const url of active) revoke.call(URL, url)
            URL.createObjectURL = create
            URL.revokeObjectURL = revoke
        }
        return results
    })
    assert.deepEqual(receipts, ['none', 'abort', 'cancel', 'destroy'].map(action => ({
        action, cancelled: true, state: action === 'destroy' ? 'destroyed' : 'closed',
        pendingUrls: 0, reads: 1, renders: action === 'none' ? 1 : 0, releases: 1,
        remainingUrls: 0, viewport: false, mounted: false, restored: true,
    })))
})

testInBrowser('a modal opened by custom shape cleanup restores the original opener in its iframe', async page => {
    for (const [nested, focusElsewhere] of [[false, false], [true, false], [false, true]]) {
        const result = await page.evaluate(async ({ nested, focusElsewhere }) => {
            const { CropperDialog } = await import('/src/index.js')
            const frame = document.createElement('iframe')
            document.body.append(frame)
            const doc = frame.contentDocument
            const source = doc.createElement('canvas').toDataURL()
            const opener = doc.createElement('button')
            opener.textContent = 'Open cropper'
            const other = doc.createElement('button')
            other.textContent = 'Other host control'
            doc.body.append(opener, other)
            opener.focus()
            const options = { ownerDocument: doc, toolbar: false }
            let first, second, outer
            try {
                if (nested) {
                    outer = new CropperDialog(source, options).open()
                    await Promise.resolve()
                }
                const trigger = outer?.element.querySelector('.oe-cropper-btn--cancel') ?? opener
                trigger.focus()
                const shapeStrategy = {
                    renderMask(_size, ownerDocument) {
                        const mask = ownerDocument.createElement('div')
                        const control = ownerDocument.createElement('button')
                        control.className = 'custom-focus-control'
                        control.textContent = 'Custom mask control'
                        mask.attachShadow({ mode: 'open' }).append(control)
                        return mask
                    },
                    getClipRegion({ width, height }) {
                        return { type: 'rect', cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2 }
                    },
                    update() {},
                    destroy() {
                        if (focusElsewhere) other.focus()
                        second = new CropperDialog(source, options).open()
                    },
                }
                first = new CropperDialog(source, { ...options, shapeStrategy }).open()
                while (first.element.querySelector('.oe-cropper-btn--confirm').disabled) {
                    await new Promise(resolve => requestAnimationFrame(resolve))
                }
                const mask = first.element.querySelector('.oe-cropper-viewport > div')
                mask.shadowRoot.querySelector('button').focus()
                if (mask.shadowRoot.activeElement?.className !== 'custom-focus-control') throw new Error('mask focus missing')
                first.cancel()
                await first.result
                const nextHasFocus = second.element.contains(doc.activeElement)
                second.cancel()
                await second.result
                const restoredTrigger = doc.activeElement === (focusElsewhere ? other : trigger)
                outer?.cancel()
                if (outer) await outer.result
                return { nextHasFocus, restoredTrigger, restoredHost: doc.activeElement === (focusElsewhere ? other : opener) }
            } finally {
                first?.destroy()
                second?.destroy()
                outer?.destroy()
                frame.remove()
            }
        }, { nested, focusElsewhere })
        assert.deepEqual(result, { nextHasFocus: true, restoredTrigger: true, restoredHost: true },
            `nested=${nested}, focusElsewhere=${focusElsewhere}`)
    }
})


testInBrowser('decoded responsive Blob sources preserve physical selected pixels and ready dimensions', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const receipts = []
        for (const realm of ['main', 'frame', 'cross']) for (const kind of ['data', 'blob', 'revoked']) {
            for (const descriptor of ['1x', '2x', '64w', 'picture-2x']) {
                const frame = realm !== 'main' ? document.createElement('iframe') : null
                if (frame) document.body.append(frame)
                const doc = frame?.contentDocument ?? document
                const view = doc.defaultView
                const sourceDocument = realm === 'cross' ? document : doc
                const canvas = doc.createElement('canvas')
                canvas.width = 64
                canvas.height = 48
                const ctx = canvas.getContext('2d')
                for (let x = 0; x < canvas.width; x++) {
                    ctx.fillStyle = x % 2 === 0 ? '#ff0000' : '#0000ff'
                    ctx.fillRect(x, 0, 1, canvas.height)
                }
                const expected = ctx.getImageData(0, 0, 64, 48).data
                const source = sourceDocument.createElement('img')
                const url = kind === 'data' ? canvas.toDataURL() : view.URL.createObjectURL(await new Promise(resolve => canvas.toBlob(resolve)))
                let picture
                if (descriptor === 'picture-2x') {
                    picture = sourceDocument.createElement('picture')
                    const candidate = sourceDocument.createElement('source')
                    candidate.srcset = `${url} 2x`
                    picture.append(candidate, source)
                    sourceDocument.body.append(picture)
                } else {
                    if (descriptor === '64w') source.sizes = '32px'
                    source.srcset = `${url} ${descriptor}`
                    sourceDocument.body.append(source)
                }
                await source.decode()
                const natural = [source.naturalWidth, source.naturalHeight]
                if (kind === 'revoked') view.URL.revokeObjectURL(url)
                const originalBitmap = view.createImageBitmap
                let sourceBitmaps = 0, sourceBitmapCloses = 0
                view.createImageBitmap = (input, ...args) => {
                    const pending = originalBitmap.call(view, input, ...args)
                    if (input !== source) return pending
                    sourceBitmaps++
                    return pending.then(bitmap => {
                        const close = bitmap.close.bind(bitmap)
                        bitmap.close = () => { sourceBitmapCloses++; close() }
                        return bitmap
                    })
                }
                const cropper = new Cropper({ source, container: doc.body, viewportSize: { width: 64, height: 48 },
                    shape: { type: 'free' }, interactions: [], output: { width: 64, height: 48, format: 'image/png' } })
                try {
                    const ready = new Promise((resolve, reject) => {
                        cropper.once('ready', resolve)
                        cropper.once('error', ({ error }) => reject(error))
                    })
                    // The initial decoded resource must survive immediate host reuse.
                    ctx.fillStyle = '#00ff00'
                    ctx.fillRect(0, 0, 64, 48)
                    picture?.querySelector('source').remove()
                    source.removeAttribute('srcset')
                    source.removeAttribute('sizes')
                    source.src = canvas.toDataURL()
                    const [{ imageSize }] = await Promise.all([ready, source.decode()])
                    const preview = cropper.element.querySelector('img')
                    const bitmap = await view.createImageBitmap(await cropper.crop())
                    let differences = 0
                    try {
                        ctx.drawImage(bitmap, 0, 0)
                        const actual = ctx.getImageData(0, 0, 64, 48).data
                        for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) differences++
                    } finally { bitmap.close() }
                    receipts.push({ realm, kind, descriptor, natural, imageSize,
                        preview: [preview.naturalWidth, preview.naturalHeight], differences, sourceBitmaps, sourceBitmapCloses })
                } finally {
                    cropper.destroy()
                    view.createImageBitmap = originalBitmap
                    source.remove()
                    picture?.remove()
                    if (kind === 'blob') view.URL.revokeObjectURL(url)
                    frame?.remove()
                }
            }
        }
        return receipts
    })
    assert.equal(result.length, 36)
    for (const receipt of result) {
        assert.deepEqual(receipt.natural, receipt.descriptor === '1x' ? [64, 48] : [32, 24])
        assert.deepEqual(receipt.imageSize, { width: 64, height: 48 }, JSON.stringify(receipt))
        assert.deepEqual(receipt.preview, [64, 48], JSON.stringify(receipt))
        assert.equal(receipt.differences, 0, JSON.stringify(receipt))
        assert.equal(receipt.sourceBitmaps, receipt.kind === 'data' ? 0 : 1, JSON.stringify(receipt))
        assert.equal(receipt.sourceBitmapCloses, receipt.sourceBitmaps, JSON.stringify(receipt))
    }
})

testInBrowser('aborting responsive Blob initialization closes a late owner-realm bitmap without encoding', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const frame = document.createElement('iframe')
        document.body.append(frame)
        const doc = frame.contentDocument
        const view = frame.contentWindow
        const canvas = doc.createElement('canvas')
        canvas.width = 64; canvas.height = 48
        const source = doc.createElement('img')
        const url = view.URL.createObjectURL(await new Promise(resolve => canvas.toBlob(resolve)))
        source.srcset = `${url} 2x`
        doc.body.append(source)
        await source.decode()
        view.URL.revokeObjectURL(url)
        const originalBitmap = view.createImageBitmap.bind(view)
        const originalUrl = view.URL.createObjectURL.bind(view.URL)
        const acquired = Promise.withResolvers(), release = Promise.withResolvers(), disposed = Promise.withResolvers()
        let requested = 0, closed = 0, encoded = 0, urls = 0, readyEvents = 0, errorEvents = 0, correctRealm = false
        view.createImageBitmap = image => {
            requested++
            correctRealm = image === source && image instanceof view.HTMLImageElement
            return originalBitmap(image).then(bitmap => {
                const close = bitmap.close.bind(bitmap)
                bitmap.close = () => { closed++; close(); disposed.resolve() }
                acquired.resolve()
                return release.promise.then(() => bitmap)
            })
        }
        view.URL.createObjectURL = blob => { urls++; return originalUrl(blob) }
        const originalToBlob = view.HTMLCanvasElement.prototype.toBlob
        view.HTMLCanvasElement.prototype.toBlob = function (...args) {
            encoded++
            return originalToBlob.apply(this, args)
        }
        const cropper = new Cropper({ source, container: doc.body, interactions: [] })
        cropper.on('ready', () => readyEvents++)
        cropper.on('error', () => errorEvents++)
        try {
            if (requested) await acquired.promise
            cropper.destroy()
            release.resolve()
            if (requested) await disposed.promise
            await Promise.resolve()
            return { requested, closed, encoded, urls, readyEvents, errorEvents, correctRealm, ready: cropper.ready, element: cropper.element }
        } finally {
            release.resolve()
            cropper.destroy()
            frame.remove()
        }
    })
    assert.deepEqual(result, { requested: 1, closed: 1, encoded: 0, urls: 0, readyEvents: 0, errorEvents: 0, correctRealm: true, ready: false, element: null })
})

testInBrowser('responsive Blob snapshot falls back to original decoded pixels when bitmap support is unavailable', async page => {
    const result = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const receipts = []
        for (const mode of ['missing', 'reject', 'throw', 'encode']) {
            const frame = document.createElement('iframe')
            document.body.append(frame)
            const doc = frame.contentDocument
            const view = doc.defaultView
            const nativeBitmap = view.createImageBitmap.bind(view)
            const canvas = doc.createElement('canvas')
            canvas.width = 64; canvas.height = 48
            const ctx = canvas.getContext('2d')
            ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 64, 48)
            const source = doc.createElement('img')
            const url = view.URL.createObjectURL(await new Promise(resolve => canvas.toBlob(resolve)))
            source.srcset = `${url} 2x`
            doc.body.append(source)
            await source.decode()
            view.URL.revokeObjectURL(url)
            if (mode === 'encode') {
                const originalToBlob = view.HTMLCanvasElement.prototype.toBlob
                let failed = false
                view.HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
                    if (!failed && this.width === 64 && this.height === 48) {
                        failed = true
                        queueMicrotask(() => callback(null))
                        return
                    }
                    return originalToBlob.call(this, callback, ...args)
                }
            } else {
                view.createImageBitmap = mode === 'missing' ? undefined : mode === 'reject'
                    ? () => Promise.reject(new Error('Bitmap unsupported'))
                    : () => { throw new Error('Bitmap unsupported') }
            }
            const cropper = new Cropper({ source, container: doc.body, viewportSize: { width: 64, height: 48 },
                shape: { type: 'free' }, output: { width: 64, height: 48, format: 'image/png' }, interactions: [] })
            try {
                const ready = new Promise((resolve, reject) => {
                    cropper.once('ready', resolve)
                    cropper.once('error', ({ error }) => reject(error))
                })
                ctx.fillStyle = '#0000ff'; ctx.fillRect(0, 0, 64, 48)
                source.removeAttribute('srcset'); source.src = canvas.toDataURL()
                const [{ imageSize }] = await Promise.all([ready, source.decode()])
                const bitmap = await nativeBitmap(await cropper.crop())
                try {
                    ctx.drawImage(bitmap, 0, 0)
                    receipts.push({ mode, imageSize, pixel: [...ctx.getImageData(10, 10, 1, 1).data] })
                } finally { bitmap.close() }
            } finally { cropper.destroy(); frame.remove() }
        }
        return receipts
    })
    assert.deepEqual(result, ['missing', 'reject', 'throw', 'encode'].map(mode => ({ mode, imageSize: { width: 32, height: 24 }, pixel: [255, 0, 0, 255] })))
})

for (const theme of ['light', 'dark']) {
    for (const forcedColors of ['none', 'active']) {
        testInBrowser(`zoom slider has visible native keyboard focus (${theme}, forced colors ${forcedColors})`, async page => {
            await page.emulateMedia({ colorScheme: theme, forcedColors })
            await page.evaluate(async theme => {
                const { CropperDialog } = await import('/src/index.js')
                const source = document.createElement('canvas')
                source.width = source.height = 128
                source.getContext('2d').fillRect(0, 0, 128, 128)
                const opener = document.createElement('button')
                opener.textContent = 'Open keyboard cropper'
                document.body.append(opener)
                opener.focus()
                window.sliderFocusProbe = { opener, dialog: new CropperDialog(source.toDataURL(), {
                    theme, viewportSize: 128, limits: { minScale: .5, maxScale: 2, allowRotation: true },
                }).open() }
            }, theme)
            const viewport = page.getByRole('group', { name: 'Image crop area' })
            const slider = page.getByRole('slider', { name: 'Zoom out / Zoom in' })
            const zoomOut = page.getByRole('button', { name: 'Zoom out' })
            const zoomIn = page.getByRole('button', { name: 'Zoom in' })
            const group = slider.locator('..')
            await page.waitForFunction(() => !document.querySelector('.oe-cropper-btn--confirm').disabled)
            await page.mouse.move(0, 0)
            await viewport.focus()
            const unfocused = await group.screenshot()
            await page.keyboard.press('Tab')
            assert.equal(await zoomOut.evaluate(el => el === document.activeElement), true)
            await page.keyboard.press('Tab')
            assert.equal(await slider.evaluate(el => el === document.activeElement && el.matches(':focus-visible')), true)
            const focused = await group.screenshot()
            // No other control now owns focus. The group must visibly change,
            // rather than merely exposing :focus-visible to the DOM.
            const changedPixels = await page.evaluate(async ({ before, after }) => {
                async function pixels(value) {
                    const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + value)).blob())
                    const canvas = document.createElement('canvas')
                    canvas.width = bitmap.width; canvas.height = bitmap.height
                    const context = canvas.getContext('2d')
                    context.drawImage(bitmap, 0, 0)
                    bitmap.close()
                    return context.getImageData(0, 0, canvas.width, canvas.height).data
                }
                const [a, b] = await Promise.all([pixels(before), pixels(after)])
                if (a.length !== b.length) throw new Error('Focus changed zoom group dimensions')
                let changed = 0
                for (let i = 0; i < a.length; i += 4) {
                    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) changed++
                }
                return changed
            }, { before: unfocused.toString('base64'), after: focused.toString('base64') })
            assert.ok(changedPixels > 0, 'Keyboard focus made no visual difference to the zoom group')
            const ring = await slider.evaluate(el => {
                const style = getComputedStyle(el)
                return { width: style.outlineWidth, style: style.outlineStyle, offset: style.outlineOffset }
            })
            assert.deepEqual(ring, { width: '2px', style: 'solid', offset: '2px' })
            const before = await viewport.locator('img').evaluate(el => parseFloat(el.style.width))
            await page.keyboard.press('ArrowRight')
            assert.ok(await viewport.locator('img').evaluate(el => parseFloat(el.style.width)) > before, 'Zoom slider keyboard input did not update the image')
            await page.keyboard.press('Tab')
            assert.equal(await zoomIn.evaluate(el => el === document.activeElement), true)
            assert.equal(await slider.evaluate(el => getComputedStyle(el).outlineStyle), 'none')
            await page.keyboard.press('Shift+Tab')
            assert.equal(await slider.evaluate(el => el === document.activeElement && el.matches(':focus-visible')), true)
            await page.keyboard.press('Escape')
            assert.deepEqual(await page.evaluate(async () => ({ result: await window.sliderFocusProbe.dialog.result,
                restored: document.activeElement === window.sliderFocusProbe.opener })), { result: null, restored: true })
        })
    }
}

for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`zoom slider reaches the full configured range and reflects the preview (${entry})`, async page => {
        const cases = [
            { min: 1, max: 1.006, aligned: false },
            { min: .2, max: 1.235, aligned: false },
            { min: .001, max: .0011, aligned: false },
            { min: .2, max: 2, aligned: true },
            { min: .75, max: .75, aligned: true },
        ]
        for (const { min, max, aligned } of cases) {
            await page.evaluate(async ({ entry, min, max }) => {
                const { CropperDialog } = await import(entry)
                const source = document.createElement('canvas')
                source.width = source.height = 256
                const ctx = source.getContext('2d')
                ctx.fillStyle = '#27ab51'
                ctx.fillRect(0, 0, 256, 256)
                const start = (256 - 256 * min) / 2
                window.rangeDialog = new CropperDialog(source.toDataURL(), {
                    viewportSize: 256, shape: { type: 'free' }, limits: { minScale: min, maxScale: max },
                    initialTransform: { scale: min, x: start, y: start },
                    customInteractions: [{ attach(ctx) { window.rangeContext = ctx }, detach() { window.rangeContext = null } }],
                    output: { width: 256, height: 256, format: 'image/png' },
                }).open()
            }, { entry, min, max })
            const slider = page.getByRole('slider')
            const range = () => slider.evaluate(el => ({
                value: el.valueAsNumber,
                scale: window.rangeContext.getTransform().scale,
                previewWidth: document.querySelector('.oe-cropper-img').getBoundingClientRect().width,
                step: el.step,
            }))
            const expectScale = async (value, label) => {
                const observed = await range()
                assert.equal(observed.scale, value, `${label} public transform`)
                // Native range serializes interior numbers (e.g. .2 + .1 as .3).
                // Endpoints are still required to match exactly.
                if (value === min || value === max) assert.equal(observed.value, value, `${label} slider endpoint`)
                else assert.ok(Math.abs(observed.value - value) <= Number.EPSILON * 4 * Math.max(1, value), `${label} slider: ${observed.value} !== ${value}`)
                // CSS serialization and layout round independently of the model.
                assert.ok(Math.abs(observed.previewWidth - 256 * value) < .02, `${label} preview: ${JSON.stringify(observed)}`)
            }
            await page.waitForFunction(() => !document.querySelector('.oe-cropper-btn--confirm').disabled)
            try {
                await expectScale(min, 'initial scale')
                await slider.focus()
                await page.keyboard.press('End')
                await expectScale(max, 'End reaches the configured maximum')
                await page.keyboard.press('Home')
                await expectScale(min, 'Home reaches the configured minimum')
                if (!aligned) {
                    await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
                    await expectScale(Math.min(min + .1, max), 'Button model and range agree')
                    const intermediate = min + (max - min) * .37
                    await page.evaluate(scale => window.rangeContext.setTransform({ scale }), intermediate)
                    await expectScale(intermediate, 'Public transform update is reflected without rounding')
                    await slider.focus()
                    await page.keyboard.press('Home')
                    await expectScale(min, 'Home after programmatic update')
                }
                if (max > min) {
                    await page.keyboard.press('ArrowRight')
                    const arrow = await range()
                    assert.ok(arrow.value > min && arrow.value <= max, 'Native arrow must zoom within range')
                    if (aligned) assert.ok(Math.abs(arrow.value - (min + .01)) < 1e-10, 'Ordinary aligned scale keeps .01 increments')
                    await expectScale(arrow.value, 'arrow input')
                    const rect = await slider.boundingBox()
                    await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
                    const pointer = await range()
                    assert.ok(pointer.value > min && pointer.value < max, 'Native pointer must reach an interior scale')
                    await expectScale(pointer.value, 'pointer input')
                }
                await slider.focus()
                await page.keyboard.press('End')
                await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
                await expectScale(max, 'Zoom in and slider agree at the limit')
                await page.getByRole('button', { name: 'Reset', exact: true }).click()
                await expectScale(min, 'Reset restores the minimum')
                if (aligned) assert.equal((await range()).step, '0.01')
                await slider.focus()
                await page.keyboard.press('End')
                await page.getByRole('button', { name: 'Apply', exact: true }).click()
                const result = await page.evaluate(async () => {
                    const blob = await window.rangeDialog.result
                    const bitmap = await createImageBitmap(blob)
                    const canvas = document.createElement('canvas')
                    canvas.width = bitmap.width; canvas.height = bitmap.height
                    const ctx = canvas.getContext('2d')
                    ctx.drawImage(bitmap, 0, 0); bitmap.close()
                    return { width: canvas.width, height: canvas.height, type: blob.type,
                        center: [...ctx.getImageData(128, 128, 1, 1).data] }
                })
                const { center, ...metadata } = result
                assert.deepEqual(metadata, { width: 256, height: 256, type: 'image/png' })
                // The very narrow .001 scale covers less than one output pixel;
                // avoid treating antialiasing of subpixel image geometry as a color bug.
                if (max > .01) assert.deepEqual(center, [39, 171, 81, 255])
            } finally { await page.evaluate(() => window.rangeDialog.destroy()) }
        }
    })
}

for (const mode of ['positive', 'ordinary', 'constrained']) {
    testInBrowser(`custom crop mask Tab order stays inside the dialog (${mode})`, async page => {
        if (mode === 'constrained') await page.setViewportSize({ width: 568, height: 200 })
        await page.evaluate(async mode => {
            const { CropperDialog } = await import('/src/index.js')
            const source = document.createElement('canvas')
            source.width = source.height = 128
            source.getContext('2d').fillRect(0, 0, 128, 128)
            const opener = document.createElement('button')
            opener.id = 'tab-opener'; opener.textContent = 'Open dialog'
            const outside = document.createElement('button')
            outside.id = 'tab-outside'; outside.textContent = 'Outside the dialog'
            outside.tabIndex = mode === 'ordinary' ? 0 : 2
            document.body.append(opener, outside); opener.focus()
            let mask
            const shapeStrategy = {
                renderMask(_size, doc) {
                    mask = doc.createElement('div')
                    mask.style.cssText = 'position:absolute;inset:0;display:flex;align-items:flex-start;gap:4px;pointer-events:none'
                    for (const [name, tabIndex] of [['p3', 3], ['p1', 1], ['p1b', 1], ['p4', 4], ['p5', 5], ['zero', 0]]) {
                        const button = doc.createElement('button')
                        button.id = name; button.textContent = name
                        button.tabIndex = mode === 'ordinary' ? 0 : tabIndex
                        button.style.pointerEvents = 'auto'
                        if (name === 'p4') button.style.display = 'none'
                        if (name === 'p5') button.disabled = true
                        mask.append(button)
                    }
                    return mask
                },
                getClipRegion(size) { return { type: 'rect', cx: size.width / 2, cy: size.height / 2, rx: size.width / 2, ry: size.height / 2 } },
                update() {}, destroy() { mask?.remove() },
            }
            window.tabDialog = new CropperDialog(source.toDataURL(), {
                viewportSize: 300, limits: { allowRotation: false }, shapeStrategy,
            }).open()
        }, mode)
        await page.waitForFunction(() => !document.querySelector('.oe-cropper-btn--confirm').disabled)
        const read = () => page.evaluate(() => {
            const active = document.activeElement
            return { name: active.id || active.getAttribute('aria-label') || active.textContent.trim(),
                inside: window.tabDialog.element.contains(active) }
        })
        const expectFocus = async name => {
            assert.deepEqual(await read(), { name, inside: true })
        }
        const forward = async names => {
            for (const name of names) { await page.keyboard.press('Tab'); await expectFocus(name) }
        }
        const backward = async names => {
            for (const name of names) { await page.keyboard.press('Shift+Tab'); await expectFocus(name) }
        }
        try {
            const ordinary = ['Image crop area', 'zero', 'Zoom out', 'Zoom out / Zoom in', 'Zoom in', 'Reset', 'Cancel', 'Apply']
            const initial = mode === 'ordinary'
                ? ['Image crop area', 'p3', 'p1', 'p1b', ...ordinary.slice(1)]
                : ['p1', 'p1b', 'p3', ...ordinary]
            // Start at the actual focused dialog root. Wrap from the final
            // footer control through the first native-priority destination.
            await forward(initial)
            await forward([initial[0]])
            await backward(['Apply', ...initial.slice(0, -1).reverse()])
            if (mode !== 'ordinary') {
                // The native document order has an outside tabindex=2
                // between p1/p1b and p3. It must not receive the next Tab.
                await page.locator('#p1').focus()
                await expectFocus('p1')
                await page.locator('#p1').evaluate(button => button.addEventListener('keydown', event => {
                    if (event.key === 'Tab') event.preventDefault()
                }, { once: true }))
                await forward(['p1', 'p1b', 'p3', 'Image crop area'])
                await backward(['p3', 'p1b', 'p1'])
                // Dynamic ordinary hidden/disabled positive controls become
                // reachable in their numbered positions when enabled.
                await page.locator('#p4').evaluate(button => { button.style.display = '' })
                await page.locator('#p5').evaluate(button => { button.disabled = false })
                await page.locator('#p3').focus()
                await forward(['p4', 'p5', 'Image crop area'])
                await backward(['p5', 'p4', 'p3'])
                if (mode === 'constrained') {
                    await page.getByRole('button', { name: 'Apply', exact: true }).focus()
                    await forward(['p1'])
                    assert.equal(await page.locator('#p1').evaluate(button => {
                        const root = button.closest('.oe-cropper-dialog'), r = root.getBoundingClientRect(), b = button.getBoundingClientRect()
                        return b.top >= r.top && b.bottom <= r.bottom
                    }), true, 'wrapping to a positive control reveals it in the short scrollable dialog')
                }
            }
            await page.keyboard.press('Escape')
            assert.deepEqual(await page.evaluate(async () => ({ result: await window.tabDialog.result,
                restored: document.activeElement.id })), { result: null, restored: 'tab-opener' })
        } finally { await page.evaluate(() => window.tabDialog.destroy()) }
    })
}

for (const mode of ['inline', 'dialog']) for (const shadow of [false, true]) {
    testInBrowser(`custom mask controls retain native pointer input without panning (${mode}, shadow=${shadow})`, async page => {
        for (const drag of [false, true]) for (const kind of ['button', 'text', 'range']) {
            await page.evaluate(async ({ mode, shadow, drag, kind }) => {
                const { Cropper, CropperDialog } = await import('/src/index.js')
                const image = document.createElement('canvas')
                image.width = 120; image.height = 80
                const ctx = image.getContext('2d')
                ctx.fillStyle = '#135f92'; ctx.fillRect(0, 0, 120, 80)
                ctx.fillStyle = '#cb482d'; ctx.fillRect(0, 0, 60, 40)
                const container = document.body.appendChild(document.createElement('div'))
                let control, mask
                const events = []
                const shapeStrategy = {
                    renderMask(_size, doc) {
                        mask = doc.createElement('div')
                        mask.style.cssText = 'position:absolute;inset:0;pointer-events:none'
                        const wrapper = mask.appendChild(doc.createElement('div'))
                        wrapper.style.cssText = 'position:absolute;top:20px;left:20px;pointer-events:auto'
                        const root = shadow ? wrapper.attachShadow({ mode: 'open' }) : wrapper
                        control = doc.createElement(kind === 'button' ? 'button' : 'input')
                        control.id = 'custom-pointer-control'
                        control.style.cssText = 'width:140px;height:32px;pointer-events:auto'
                        if (kind === 'button') { control.type = 'button'; control.textContent = 'Custom action' }
                        else {
                            control.type = kind === 'text' ? 'text' : 'range'
                            if (kind === 'range') { control.min = '0'; control.max = '100'; control.value = '20' }
                            else control.value = 'alpha beta'
                        }
                        root.append(control)
                        for (const type of ['pointerdown', 'click', 'input']) {
                            control.addEventListener(type, event => events.push([type, event.isTrusted]))
                        }
                        return mask
                    },
                    getClipRegion({ width, height }) {
                        return { type: 'rect', cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2 }
                    },
                    update() {}, destroy() { mask?.remove() },
                }
                const options = { shapeStrategy, viewportSize: { width: 320, height: 240 },
                    ...(!drag ? { interactions: ['wheel', 'pinch', 'keyboard'] } : {}) }
                let instance
                if (mode === 'inline') {
                    instance = new Cropper({ source: image.toDataURL(), container, ...options })
                    await new Promise((resolve, reject) => {
                        if (instance.ready) resolve()
                        else { instance.once('ready', resolve); instance.once('error', ({ error }) => reject(error)) }
                    })
                } else {
                    instance = new CropperDialog(image.toDataURL(), { ...options, toolbar: false }).open(container)
                }
                window.pointerFixture = { instance, container, control: () => control, events }
            }, { mode, shadow, drag, kind })
            const label = JSON.stringify({ mode, shadow, drag, kind })
            try {
                await page.waitForFunction(() => window.pointerFixture.control()?.isConnected)
                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
                const control = page.locator('#custom-pointer-control')
                const viewport = page.locator('.oe-cropper-viewport')
                const read = () => page.evaluate(() => {
                    const { instance, control, events } = window.pointerFixture
                    const element = control()
                    const img = document.querySelector('.oe-cropper-viewport img')
                    const matrix = new DOMMatrix(getComputedStyle(img).transform)
                    return { focused: element.getRootNode().activeElement === element,
                        value: element.value, events: [...events], x: matrix.e, y: matrix.f,
                        width: parseFloat(img.style.width), angle: Math.atan2(matrix.b, matrix.a) }
                })
                const before = await read()
                const box = await control.boundingBox()
                if (kind === 'range') {
                    await page.mouse.move(box.x + box.width * .2, box.y + box.height / 2)
                    await page.mouse.down()
                    await page.mouse.move(box.x + box.width * .85, box.y + box.height / 2, { steps: 5 })
                    await page.mouse.up()
                } else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
                const after = await read()
                assert.equal(after.focused, true, label)
                assert.ok(after.events.some(([type]) => type === 'click') && after.events.every(([, trusted]) => trusted), label)
                assert.deepEqual([after.x, after.y, after.width, after.angle],
                    [before.x, before.y, before.width, before.angle], label)
                if (kind === 'range') {
                    assert.ok(Number(after.value) > 20 && after.events.some(([type]) => type === 'input'), label)
                    await page.keyboard.press('ArrowRight')
                    assert.equal(Number((await read()).value), Number(after.value) + 1, label)
                } else if (kind === 'text') {
                    await page.keyboard.press('Control+a')
                    await page.keyboard.type('edited')
                    assert.equal((await read()).value, 'edited', label)
                }
                const keyboard = await read()
                assert.deepEqual([keyboard.x, keyboard.y, keyboard.width, keyboard.angle],
                    [before.x, before.y, before.width, before.angle], label)
                const bounds = await viewport.boundingBox()
                await page.mouse.move(bounds.x + bounds.width * .6, bounds.y + bounds.height * .8)
                await page.mouse.down()
                await page.mouse.move(bounds.x + bounds.width * .6 + 30, bounds.y + bounds.height * .8, { steps: 4 })
                await page.mouse.up()
                const panned = await read()
                assert.ok(Math.abs(panned.x - before.x - (drag ? 30 : 0)) < .1, label + ': background pan')
                assert.deepEqual([panned.y, panned.width, panned.angle], [before.y, before.width, before.angle], label)
            } finally {
                await page.evaluate(() => {
                    window.pointerFixture.instance.destroy()
                    window.pointerFixture.container.remove()
                })
                assert.equal(await page.locator('.oe-cropper-viewport').count(), 0, label)
            }
        }
    })
}

for (const mode of ['inline', 'dialog']) for (const shadow of [false, true]) {
    testInBrowser(`custom mask native scrollers retain trusted vertical wheel input (${mode}, shadow=${shadow})`, async page => {
        await page.evaluate(async ({ mode, shadow }) => {
            const { Cropper, CropperDialog } = await import('/src/index.js')
            const image = document.createElement('canvas')
            image.width = image.height = 240
            const ctx = image.getContext('2d')
            ctx.fillStyle = '#135f92'; ctx.fillRect(0, 0, 240, 240)
            const container = document.body.appendChild(document.createElement('div'))
            let control, mask
            const wheelEvents = []
            const shapeStrategy = {
                renderMask(_size, doc) {
                    mask = doc.createElement('div')
                    mask.style.cssText = 'position:absolute;inset:0;pointer-events:none'
                    const wrapper = mask.appendChild(doc.createElement('div'))
                    wrapper.style.cssText = 'position:absolute;top:8px;left:8px;pointer-events:auto'
                    const root = shadow ? wrapper.attachShadow({ mode: 'open' }) : wrapper
                    control = doc.createElement('textarea')
                    control.style.cssText = 'width:100px;height:60px;overflow:auto;resize:none'
                    control.setAttribute('aria-label', 'Custom notes')
                    control.value = Array.from({ length: 25 }, (_, i) => 'line ' + i).join('\n')
                    root.append(control)
                    return mask
                },
                getClipRegion({ width, height }) {
                    return { type: 'rect', cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2 }
                },
                update() {}, destroy() { mask?.remove() },
            }
            const options = { shapeStrategy, viewportSize: 240 }
            let instance
            if (mode === 'inline') {
                instance = new Cropper({ source: image.toDataURL(), container, ...options })
                await new Promise((resolve, reject) => {
                    if (instance.ready) resolve()
                    else { instance.once('ready', resolve); instance.once('error', ({ error }) => reject(error)) }
                })
            } else {
                instance = new CropperDialog(image.toDataURL(), { ...options, toolbar: false }).open(container)
            }
            window.wheelFixture = { instance, container, control: () => control, wheelEvents }
        }, { mode, shadow })
        try {
            await page.waitForFunction(() => window.wheelFixture.control()?.isConnected)
            if (mode === 'dialog') await page.waitForFunction(() => document.querySelector('.oe-cropper-btn--confirm')?.disabled === false)
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
            const control = page.getByRole('textbox', { name: 'Custom notes' })
            const viewport = page.locator('.oe-cropper-viewport')
            await viewport.evaluate(el => el.addEventListener('wheel', event => window.wheelFixture.wheelEvents.push({
                trusted: event.isTrusted, prevented: event.defaultPrevented, target: event.composedPath()[0].tagName,
            })))
            const read = () => page.evaluate(() => {
                const { control, wheelEvents } = window.wheelFixture
                const element = control()
                const img = document.querySelector('.oe-cropper-viewport img')
                const matrix = new DOMMatrix(getComputedStyle(img).transform)
                return { focused: element.getRootNode().activeElement === element,
                    scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
                    wheelEvents: [...wheelEvents], geometry: [matrix.e, matrix.f, parseFloat(img.style.width)] }
            })
            await control.click()
            await control.hover()
            const before = await read()
            assert.equal(before.focused, true)
            assert.ok(before.scrollHeight > before.clientHeight)
            assert.equal(before.scrollTop, 0)
            await page.mouse.wheel(0, 90)
            await page.waitForFunction(() => window.wheelFixture.wheelEvents.length === 1)
            assert.deepEqual((await read()).wheelEvents, [{ trusted: true, prevented: false, target: 'TEXTAREA' }])
            await page.waitForFunction(() => window.wheelFixture.control().scrollTop === 90)
            const scrolled = await read()
            assert.ok(scrolled.scrollTop > 0)
            assert.deepEqual(scrolled.geometry, before.geometry)
            // The same wheel handler must still zoom toward the cursor on the
            // crop area outside the custom control.
            const bounds = await viewport.boundingBox()
            await page.mouse.move(bounds.x + bounds.width - 15, bounds.y + bounds.height - 15)
            await page.mouse.wheel(0, -80)
            await page.waitForFunction(() => window.wheelFixture.wheelEvents.length === 2)
            const zoomed = await read()
            assert.deepEqual(zoomed.wheelEvents[1], { trusted: true, prevented: true, target: 'DIV' })
            assert.ok(Math.abs(zoomed.geometry[2] - before.geometry[2] * 1.08) < .02)
            assert.equal(zoomed.scrollTop, scrolled.scrollTop)
        } finally {
            await page.evaluate(() => {
                window.wheelFixture.instance.destroy()
                window.wheelFixture.container.remove()
            })
        }
    })
}

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`ready and synchronous mount use the visible initial crop layout (${modulePath})`, async page => {
        const cases = await page.evaluate(async modulePath => {
            const { Cropper } = await import(modulePath)
            const css = document.createElement('style')
            css.textContent = '.initial-layout-host > .oe-cropper-viewport { max-width: 100%; } .initial-layout-host.border-box > .oe-cropper-viewport { box-sizing: border-box; border: 2px solid transparent; }'
            document.head.append(css)
            const source = document.createElement('canvas')
            source.width = 400; source.height = 200
            const ctx = source.getContext('2d')
            for (const [color, x, y] of [['#f00', 0, 0], ['#0f0', 200, 0], ['#00f', 0, 100], ['#ff0', 200, 100]]) {
                ctx.fillStyle = color; ctx.fillRect(x, y, 200, 100)
            }
            const pixels = async blob => {
                const bitmap = await createImageBitmap(blob)
                const output = document.createElement('canvas')
                output.width = bitmap.width; output.height = bitmap.height
                const ctx = output.getContext('2d')
                ctx.drawImage(bitmap, 0, 0); bitmap.close()
                return [[25, 60], [75, 60], [25, 90], [75, 90], [25, 130], [75, 130]].map(
                    ([x, y]) => [...ctx.getImageData(x, y, 1, 1).data])
            }
            const stable = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
            const results = []
            for (const mode of ['initial', 'late', 'remount']) {
                for (const [width, extra, contentWidth, contentHeight, borderBox = false] of [
                    [200, '', 200, 200], [100, '', 100, 200], [100.5, '', 100.5, 200],
                    [100.5, 'transform:scale(.75);transform-origin:0 0;', 100.5, 200],
                    [100.5, 'zoom:1.5;', 100.5, 200],
                    [100.5, '', 96.5, 196, true],
                ]) {
                    const host = document.createElement('div')
                    host.className = 'initial-layout-host' + (borderBox ? ' border-box' : '')
                    host.style.cssText = 'width:' + width + 'px;' + extra
                    const wide = document.createElement('div')
                    wide.style.width = '200px'
                    document.body.append(wide, host)
                    const options = { source: source.toDataURL(), viewportSize: 200, shape: { type: 'free' },
                        output: { width: 100, height: 200, format: 'image/png' } }
                    if (mode === 'initial') options.container = host
                    if (mode === 'remount') options.container = wide
                    const cropper = new Cropper(options)
                    const changes = [], encoded = []
                    cropper.on('change', ({ transform }) => changes.push(transform))
                    cropper.on('crop', ({ transform }) => encoded.push(transform))
                    const read = () => {
                        const img = cropper.element.querySelector('img')
                        return { transform: cropper.getTransform(), image: [parseFloat(img.style.width), parseFloat(img.style.height)] }
                    }
                    try {
                        const early = await new Promise((resolve, reject) => {
                            cropper.once('error', ({ error }) => reject(error))
                            cropper.once('ready', () => {
                                if (mode !== 'initial') cropper.mount(host)
                                // Encode synchronously at the public ready/mount entry point,
                                // before the browser delivers its first resize notification.
                                const geometry = read(), changesAtReady = changes.length
                                const first = cropper.crop()
                                resolve({ geometry, changesAtReady, first })
                            })
                        })
                        const nativeSize = await new Promise(resolve => {
                            const observer = new ResizeObserver(([entry]) => {
                                observer.disconnect(); resolve([entry.contentRect.width, entry.contentRect.height])
                            })
                            observer.observe(cropper.element)
                        })
                        const immediate = await pixels(await early.first)
                        await stable()
                        const settled = read()
                        const after = await pixels(await cropper.crop())
                        results.push({ mode, width, extra, contentWidth, contentHeight, nativeSize,
                            ready: early.geometry, settled, immediate, after, encoded, changesAtReady: early.changesAtReady,
                            changes: changes.length })
                    } finally { cropper.destroy(); host.remove(); wide.remove() }
                }
            }
            css.remove()
            return results
        }, modulePath)
        const red = [255, 0, 0, 255], green = [0, 255, 0, 255]
        const blue = [0, 0, 255, 255], yellow = [255, 255, 0, 255], black = [0, 0, 0, 255]
        assert.equal(cases.length, 18)
        for (const item of cases) {
            const label = `${item.mode}/${item.width}/${item.extra}`
            assert.deepEqual(item.nativeSize, [item.contentWidth, item.contentHeight], label)
            const expected = item.width === 200 ? [red, green, red, green, blue, yellow] : [black, black, red, green, black, black]
            assert.deepEqual(item.immediate, expected, label + ': ready/mount crop')
            assert.deepEqual(item.after, expected, label + ': settled crop')
            assert.deepEqual(item.ready, item.settled, label + ': initial geometry')
            assert.deepEqual(item.ready.image, [item.contentWidth, item.contentWidth / 2], label)
            assert.ok(Math.abs(item.ready.transform.y - (item.contentHeight - item.contentWidth / 2) / 2) < 1e-8, label)
            assert.deepEqual(item.encoded, [item.ready.transform, item.ready.transform], label + ': crop metadata')
            assert.equal(item.changes, item.changesAtReady, label + ': no duplicate resize event')
            if (item.width === 200) assert.equal(item.changesAtReady, 0, label + ': unchanged mount')
            else if (item.mode !== 'initial') assert.equal(item.changesAtReady, 1, label + ': synchronous mount change')
        }
    })
}

testInBrowser('initial hidden and detached mounts retain configured geometry until native layout is measurable', async page => {
    const results = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const style = document.createElement('style')
        style.textContent = '.hidden-layout-host > .oe-cropper-viewport { max-width:100%; }'
        document.head.append(style)
        const source = document.createElement('canvas')
        source.width = 400; source.height = 200
        const ctx = source.getContext('2d')
        ctx.fillStyle = '#f00'; ctx.fillRect(0, 0, 400, 200)
        const colorAt = async blob => {
            const bitmap = await createImageBitmap(blob)
            const c = document.createElement('canvas'); c.width = bitmap.width; c.height = bitmap.height
            const ctx = c.getContext('2d'); ctx.drawImage(bitmap, 0, 0); bitmap.close()
            return [...ctx.getImageData(25, 60, 1, 1).data]
        }
        const results = []
        for (const mode of ['hidden', 'detached']) {
            const host = document.createElement('div')
            host.className = 'hidden-layout-host'
            host.style.width = '100px'
            if (mode === 'hidden') { host.style.display = 'none'; document.body.append(host) }
            const cropper = new Cropper({ source: source.toDataURL(), container: host, viewportSize: 200,
                shape: { type: 'free' }, output: { width: 100, height: 200, format: 'image/png' } })
            let changes = 0
            cropper.on('change', () => changes++)
            try {
                await new Promise((resolve, reject) => {
                    cropper.once('ready', resolve); cropper.once('error', ({ error }) => reject(error))
                })
                const initial = { size: cropper.element.getBoundingClientRect().width, transform: cropper.getTransform(),
                    color: await colorAt(await cropper.crop()), changes }
                const measured = new Promise(resolve => {
                    const observer = new ResizeObserver(([entry]) => {
                        if (entry.contentRect.width === 100) { observer.disconnect(); resolve(entry.contentRect.width) }
                    })
                    observer.observe(cropper.element)
                })
                if (mode === 'hidden') host.style.display = ''
                else document.body.append(host)
                const width = await measured
                const shown = { width, transform: cropper.getTransform(), color: await colorAt(await cropper.crop()), changes }
                results.push({ mode, initial, shown })
            } finally { cropper.destroy(); host.remove() }
        }
        style.remove()
        return results
    })
    for (const { mode, initial, shown } of results) {
        assert.deepEqual(initial, { size: 0, transform: { x: 0, y: 50, scale: 1, rotation: 0 },
            color: [255, 0, 0, 255], changes: 0 }, mode)
        assert.deepEqual(shown, { width: 100, transform: { x: 0, y: 75, scale: 1, rotation: 0 },
            color: [0, 0, 0, 255], changes: 1 }, mode)
    }
})

testInBrowser('native resize measurement remains authoritative for CSSOM fractional refinement', async page => {
    const results = await page.evaluate(async () => {
        const { Cropper } = await import('/src/index.js')
        const style = document.createElement('style')
        style.textContent = '.fraction-refine-host > .oe-cropper-viewport { max-width:100%; }'
        document.head.append(style)
        const source = document.createElement('canvas')
        source.width = 400; source.height = 200
        const results = []
        for (const zoom of [1, 1.25]) {
            const host = document.createElement('div')
            host.className = 'fraction-refine-host'
            host.style.cssText = 'width:100.3333px;zoom:' + zoom
            document.body.append(host)
            const cropper = new Cropper({ source: source.toDataURL(), container: host, viewportSize: 200 })
            const changes = []
            cropper.on('change', ({ transform }) => changes.push(transform))
            try {
                const early = await new Promise((resolve, reject) => {
                    cropper.once('error', ({ error }) => reject(error))
                    cropper.once('ready', () => resolve({
                        width: parseFloat(getComputedStyle(cropper.element).width), transform: cropper.getTransform(), changes: changes.length,
                    }))
                })
                const nativeWidth = await new Promise(resolve => {
                    const observer = new ResizeObserver(([entry]) => { observer.disconnect(); resolve(entry.contentRect.width) })
                    observer.observe(cropper.element)
                })
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
                results.push({ zoom, early, nativeWidth, settled: cropper.getTransform(), changes: changes.length })
            } finally { cropper.destroy(); host.remove() }
        }
        style.remove()
        return results
    })
    for (const item of results) {
        assert.ok(Math.abs(item.early.transform.y - (100 - item.early.width / 4)) < 1e-8)
        assert.ok(Math.abs(item.settled.y - (100 - item.nativeWidth / 4)) < 1e-8)
        assert.equal(item.changes - item.early.changes, item.early.width === item.nativeWidth ? 0 : 1,
            'Only an actual native layout refinement may publish a later change')
    }
})

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`native gestures use content coordinates inside bordered crop viewports (${modulePath})`, async page => {
        for (const scenario of [
            { border: [0, 0, 0, 0], sizing: 'content-box', scale: [1, 1] },
            { border: [0, 0, 0, 0], sizing: 'content-box', scale: [1.5, .5] },
            { border: [12, 12, 12, 12], sizing: 'content-box', scale: [1, 1] },
            { border: [6, 8, 10, 12], sizing: 'content-box', scale: [1.5, .5] },
            { border: [6, 8, 10, 12], sizing: 'border-box', scale: [1.5, .5] },
        ]) {
            const { scale } = scenario
            const label = JSON.stringify(scenario)
            const origin = await page.evaluate(async ({ modulePath, scenario }) => {
                const { Cropper } = await import(modulePath)
                const { border, sizing, scale } = scenario
                const host = document.createElement('div')
                host.className = 'gesture-border-host'
                Object.assign(host.style, { position: 'fixed', left: '50px', top: '50px',
                    transform: `scale(${scale.join(',')})`, transformOrigin: '0 0' })
                const css = document.createElement('style')
                css.textContent = `.gesture-border-host > .oe-cropper-viewport {
                    box-sizing: ${sizing}; border-style: solid; border-color: transparent;
                    border-width: ${border.map(value => value + 'px').join(' ')}; }`
                document.head.append(css)
                document.body.append(host)
                const source = document.createElement('canvas')
                source.width = source.height = 200
                const paint = source.getContext('2d')
                paint.fillStyle = '#f00'; paint.fillRect(0, 0, 200, 200)
                const viewportSize = sizing === 'border-box'
                    ? { width: 200 + border[1] + border[3], height: 200 + border[0] + border[2] }
                    : 200
                const cropper = new Cropper({ source: source.toDataURL(), container: host, viewportSize, shape: { type: 'free' } })
                await new Promise((resolve, reject) => {
                    cropper.once('ready', resolve)
                    cropper.once('error', ({ error }) => reject(error))
                })
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
                cropper.setTransform({ x: 0, y: 0 })
                const rect = () => {
                    const { x, y, width, height } = cropper.element.querySelector('img').getBoundingClientRect()
                    return { x, y, width, height }
                }
                const events = []
                for (const type of ['wheel', 'pointermove', 'touchmove']) {
                    cropper.element.addEventListener(type, event => {
                        events.push({ type, trusted: event.isTrusted, prevented: event.defaultPrevented })
                    })
                }
                window.borderGesture = { cropper, host, css, rect, events }
                return rect()
            }, { modulePath, scenario })
            const closeTo = (actual, expected, message, tolerance = 1e-8) =>
                assert.ok(Math.abs(actual - expected) < tolerance, `${label}: ${message}, ${actual} vs ${expected}`)
            const read = () => page.evaluate(() => ({ transform: borderGesture.cropper.getTransform(),
                image: borderGesture.rect(), events: borderGesture.events }))
            const point = (x, y) => ({ x: origin.x + x * scale[0], y: origin.y + y * scale[1] })
            const assertAnchor = (image, x, y) => {
                const target = point(x, y)
                closeTo(image.x + image.width * x / 200, target.x, 'rendered horizontal anchor', .06)
                closeTo(image.y + image.height * y / 200, target.y, 'rendered vertical anchor', .06)
            }
            const cdp = await page.context().newCDPSession(page)
            try {
                closeTo(origin.width, 200 * scale[0], 'initial visual width')
                closeTo(origin.height, 200 * scale[1], 'initial visual height')
                const pivot = point(50, 80)
                await page.mouse.move(pivot.x, pivot.y)
                for (let step = 1; step <= 3; step++) {
                    await page.mouse.wheel(0, -80)
                    await page.waitForFunction(count => borderGesture.events.filter(event => event.type === 'wheel').length === count, step)
                    const { transform, image, events } = await read()
                    closeTo(transform.scale, 1.08 ** step, 'wheel scale')
                    closeTo(transform.x, 50 * (1 - transform.scale), 'wheel x')
                    closeTo(transform.y, 80 * (1 - transform.scale), 'wheel y')
                    assertAnchor(image, 50, 80)
                    assert.deepEqual(events.filter(event => event.type === 'wheel').at(-1),
                        { type: 'wheel', trusted: true, prevented: true })
                }
                await page.evaluate(() => borderGesture.cropper.setTransform({ x: 0, y: 0, scale: 1 }))
                const end = point(122, 116)
                await page.mouse.down()
                await page.mouse.move(end.x, end.y)
                await page.mouse.up()
                const drag = await read()
                closeTo(drag.transform.x, 72, 'drag x')
                closeTo(drag.transform.y, 36, 'drag y')
                closeTo(drag.image.x - origin.x, 72 * scale[0], 'rendered drag x', .06)
                closeTo(drag.image.y - origin.y, 36 * scale[1], 'rendered drag y', .06)
                assert.ok(drag.events.some(event => event.type === 'pointermove' && event.trusted))
                await page.evaluate(() => borderGesture.cropper.setTransform({ x: 0, y: 0, scale: 1 }))
                const sendTouch = (type, points) => cdp.send('Input.dispatchTouchEvent', {
                    type, touchPoints: points.map(([x, y], id) => ({ ...point(x, y), id })),
                })
                // Turn the two fingers through 90 degrees, while increasing
                // their distance in content coordinates from 40 to 60px.
                await sendTouch('touchStart', [[60, 80], [100, 80]])
                await sendTouch('touchMove', [[80, 50], [80, 110]])
                await sendTouch('touchEnd', [])
                const pinch = await read()
                closeTo(pinch.transform.scale, 1.5, 'pinch scale')
                closeTo(pinch.transform.x, -40, 'pinch x')
                closeTo(pinch.transform.y, -40, 'pinch y')
                assertAnchor(pinch.image, 80, 80)
                assert.ok(pinch.events.some(event => event.type === 'touchmove' && event.trusted && event.prevented))
            } finally {
                await cdp.detach()
                await page.evaluate(() => {
                    const { cropper, host, css } = borderGesture
                    cropper.destroy(); host.remove(); css.remove()
                })
            }
        }
    }, { hasTouch: true })
}

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`custom clip callbacks keep the crop invocation frame across a responsive remount (${modulePath})`, async page => {
        const samplePoints = [[25, 20], [10, 90], [25, 70], [25, 90], [150, 70], [150, 90],
            [25, 110], [150, 110], [25, 130], [150, 130], [25, 180]]
        const cases = await page.evaluate(async ({ modulePath, samplePoints }) => {
            const { Cropper } = await import(modulePath)
            const css = document.head.appendChild(document.createElement('style'))
            css.textContent = '.clip-frame-host > .oe-cropper-viewport { max-width: 100%; }'
            const source = document.createElement('canvas')
            source.width = 400; source.height = 200
            const paint = source.getContext('2d')
            for (const [color, x, y] of [['#f00', 0, 0], ['#0f0', 200, 0], ['#00f', 0, 100], ['#ff0', 200, 100]]) {
                paint.fillStyle = color; paint.fillRect(x, y, 200, 100)
            }
            const receipts = []
            for (const [initial, destination, action] of [
                [200, 100, 'remount'], [100, 200, 'remount'], [200, 200, 'remount'],
                [200, 100, 'nested'], [200, 200, 'transform'],
            ]) {
                const hosts = [initial, destination].map(width => {
                    const host = document.createElement('div')
                    host.className = 'clip-frame-host'
                    host.style.width = width + 'px'
                    document.body.append(host)
                    return host
                })
                let cropper, interact = false, nested, mask, receipt, destroys = 0
                const clips = [], updates = [], errors = [], events = new Map()
                const shapeStrategy = {
                    renderMask(_size, ownerDocument) { mask = ownerDocument.createElement('div'); return mask },
                    update(size) { updates.push({ ...size }) },
                    getClipRegion(size) {
                        clips.push({ ...size })
                        const region = { type: 'rect', cx: size.width / 2, cy: size.height / 2,
                            rx: size.width / 2, ry: size.height / 2 }
                        // A host can synchronously perform another public action
                        // while resolving a valid region for the supplied size.
                        if (interact) {
                            interact = false
                            if (action === 'transform') cropper.setTransform({ x: 20 })
                            else cropper.mount(hosts[1])
                            if (action === 'nested') nested = cropper.crop()
                        }
                        return region
                    },
                    destroy() { destroys++; mask?.remove() },
                }
                cropper = new Cropper({ source: source.toDataURL(), container: hosts[0], viewportSize: 200,
                    shapeStrategy, interactions: [], output: { width: 200, height: 200, format: 'image/png' } })
                cropper.on('crop', ({ blob, transform }) => events.set(blob, transform))
                cropper.on('error', ({ error }) => errors.push(error.message))
                const geometry = () => ({
                    transform: cropper.getTransform(),
                    size: [cropper.element.clientWidth, cropper.element.clientHeight],
                    image: [parseFloat(cropper.element.querySelector('img').style.width),
                        parseFloat(cropper.element.querySelector('img').style.height)],
                })
                const read = async blob => {
                    const bitmap = await createImageBitmap(blob)
                    const canvas = document.createElement('canvas')
                    canvas.width = bitmap.width; canvas.height = bitmap.height
                    const ctx = canvas.getContext('2d')
                    ctx.drawImage(bitmap, 0, 0); bitmap.close()
                    return { pixels: samplePoints.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]),
                        transform: events.get(blob) }
                }
                try {
                    await new Promise((resolve, reject) => {
                        cropper.once('ready', resolve)
                        cropper.once('error', ({ error }) => reject(error))
                    })
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
                    const oldGeometry = geometry()
                    const before = await read(await cropper.crop())
                    interact = true
                    const pending = cropper.crop()
                    const nextGeometry = geometry()
                    const during = await read(await pending)
                    const nestedOutput = nested ? await read(await nested) : null
                    const after = await read(await cropper.crop())
                    receipt = { action, initial, destination, oldGeometry, nextGeometry, before, during, after,
                        nestedOutput, clips, updates, errors, count: events.size,
                        mounted: cropper.element.parentNode === hosts[action === 'transform' ? 0 : 1] }
                } finally {
                    cropper.destroy(); cropper.destroy()
                    hosts.forEach(host => host.remove())
                }
                receipts.push({ ...receipt, destroys })
            }
            css.remove()
            return receipts
        }, { modulePath, samplePoints })
        const expectedGeometry = (width, x = 0) => {
            const fit = width / 400
            return { transform: { x, y: (200 - 200 * fit) / 2, scale: 1, rotation: 0 },
                size: [width, 200], image: [400 * fit, 200 * fit] }
        }
        // Independent source-quadrant oracle in the public viewport coordinates.
        const expectedCrop = geometry => {
            const [width, height] = geometry.size
            const fit = Math.min(width / 400, height / 200)
            const { x, y } = geometry.transform
            const pixels = samplePoints.map(([px, py]) => {
                const sx = ((px + .5) * width / 200 - x) / fit
                const sy = ((py + .5) * height / 200 - y) / fit
                if (sx < 0 || sx >= 400 || sy < 0 || sy >= 200) return [0, 0, 0, 255]
                if (sy < 100) return sx < 200 ? [255, 0, 0, 255] : [0, 255, 0, 255]
                return sx < 200 ? [0, 0, 255, 255] : [255, 255, 0, 255]
            })
            return { pixels, transform: geometry.transform }
        }
        assert.equal(cases.length, 5)
        for (const item of cases) {
            const { initial, destination, action } = item
            const label = `${initial}/${destination}/${action}`
            const old = expectedGeometry(initial)
            const next = expectedGeometry(destination, action === 'transform' ? 20 : 0)
            assert.deepEqual(item.oldGeometry, old, label + ': starting preview')
            assert.deepEqual(item.nextGeometry, next, label + ': latest preview in the same turn')
            assert.deepEqual(item.before, expectedCrop(old), label + ': ordinary crop')
            assert.deepEqual(item.during, expectedCrop(old), label + ': invocation frame and event metadata')
            assert.deepEqual(item.after, expectedCrop(next), label + ': subsequent crop')
            assert.deepEqual(item.nestedOutput, action === 'nested' ? expectedCrop(next) : null, label + ': nested crop')
            const startSize = { width: initial, height: 200 }, endSize = { width: destination, height: 200 }
            assert.deepEqual(item.clips, action === 'nested' ? [startSize, startSize, endSize, endSize]
                : [startSize, startSize, endSize], label + ': captured region sizes')
            assert.deepEqual(item.updates, [...(initial === 200 ? [] : [startSize]),
                ...(destination === initial ? [] : [endSize])], label + ': actual layout updates')
            assert.equal(item.count, action === 'nested' ? 4 : 3)
            assert.deepEqual(item.errors, [])
            assert.equal(item.mounted, true)
            assert.equal(item.destroys, 1)
        }
    })

    testInBrowser(`clip callback failure or destruction keeps crop settlement and ownership coherent (${modulePath})`, async page => {
        const cases = await page.evaluate(async modulePath => {
            const { Cropper } = await import(modulePath)
            const source = document.createElement('canvas')
            source.width = source.height = 16
            source.getContext('2d').fillRect(0, 0, 16, 16)
            const original = HTMLCanvasElement.prototype.toBlob
            let encodes = 0
            HTMLCanvasElement.prototype.toBlob = function (...args) { encodes++; return original.apply(this, args) }
            const receipts = []
            try {
                for (const action of ['throw', 'destroy', 'destroyAndThrow']) {
                    const host = document.body.appendChild(document.createElement('div'))
                    const sentinel = new Error('custom clip failure')
                    let cropper, failure = true, destroys = 0, cropEvents = 0, mask
                    const errors = []
                    const shapeStrategy = {
                        renderMask(_size, doc) { mask = doc.createElement('div'); return mask },
                        update() {},
                        getClipRegion({ width, height }) {
                            if (failure) {
                                if (action !== 'throw') cropper.destroy()
                                if (action !== 'destroy') throw sentinel
                            }
                            return { type: 'rect', cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2 }
                        },
                        destroy() { destroys++; mask?.remove() },
                    }
                    cropper = new Cropper({ source: source.toDataURL(), container: host, viewportSize: 16,
                        shapeStrategy, interactions: [], output: { width: 16, format: 'image/png' } })
                    cropper.on('crop', () => cropEvents++)
                    cropper.on('error', ({ error }) => errors.push(error))
                    try {
                        await new Promise((resolve, reject) => {
                            cropper.once('ready', resolve); cropper.once('error', ({ error }) => reject(error))
                        })
                        const before = encodes
                        let rejection
                        try { await cropper.crop() } catch (error) { rejection = error }
                        const failed = { rejected: rejection instanceof Error, sameError: rejection === sentinel,
                            events: errors.map(error => error === sentinel), cropEvents, encodes: encodes - before,
                            alive: cropper.ready, mounted: !!host.querySelector('.oe-cropper-viewport') }
                        let retry = null
                        failure = false
                        if (action === 'throw') {
                            const blob = await cropper.crop()
                            retry = { type: blob.type, encodes: encodes - before, cropEvents }
                        }
                        cropper.destroy(); cropper.destroy()
                        receipts.push({ action, failed, retry, destroys, remaining: host.children.length })
                    } finally { cropper.destroy(); host.remove() }
                }
            } finally { HTMLCanvasElement.prototype.toBlob = original }
            return receipts
        }, modulePath)
        assert.deepEqual(cases, [
            { action: 'throw', failed: { rejected: true, sameError: true, events: [true], cropEvents: 0, encodes: 0,
                alive: true, mounted: true }, retry: { type: 'image/png', encodes: 1, cropEvents: 1 }, destroys: 1, remaining: 0 },
            { action: 'destroy', failed: { rejected: true, sameError: false, events: [], cropEvents: 0, encodes: 0,
                alive: false, mounted: false }, retry: null, destroys: 1, remaining: 0 },
            { action: 'destroyAndThrow', failed: { rejected: true, sameError: true, events: [], cropEvents: 0, encodes: 0,
                alive: false, mounted: false }, retry: null, destroys: 1, remaining: 0 },
        ])
    })
}

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`partial transform reads merge the current live state and preserve getter errors (${modulePath})`, async page => {
        const cases = await page.evaluate(async modulePath => {
            const { Cropper } = await import(modulePath)
            const canvas = document.createElement('canvas')
            canvas.width = 400; canvas.height = 200
            const receipts = []
            for (const action of ['plain', 'nested', 'explicit', 'revert', 'same', 'unchanged', 'throw', 'destroy', 'destroyAndThrow']) {
                const host = document.body.appendChild(document.createElement('div'))
                const cropper = new Cropper({ source: canvas.toDataURL(), container: host, viewportSize: 200, interactions: [] })
                try {
                    await new Promise((resolve, reject) => {
                        cropper.once('ready', resolve); cropper.once('error', ({ error }) => reject(error))
                    })
                    const initial = cropper.getTransform()
                    const events = []
                    cropper.on('change', ({ transform }) => events.push(transform))
                    cropper.on('destroy', () => events.push('destroy'))
                    let reads = 0
                    const sentinel = new Error('partial accessor failed')
                    let outcome = 'returned'
                    try {
                        cropper.setTransform(Object.create({
                            get x() {
                                reads++
                                if (action === 'nested' || action === 'unchanged' || action === 'throw') cropper.setTransform({ y: 71 })
                                if (action === 'explicit' || action === 'revert') cropper.setTransform({ x: 25, y: 71 })
                                if (action === 'same') cropper.setTransform({ x: 12, y: 71 })
                                if (action === 'destroy' || action === 'destroyAndThrow') cropper.destroy()
                                if (action === 'throw' || action === 'destroyAndThrow') throw sentinel
                                return action === 'unchanged' || action === 'revert' ? initial.x : 12
                            },
                        }))
                    } catch (error) { outcome = error === sentinel ? 'original' : error.message }
                    const preview = cropper.element?.querySelector('img')
                    receipts.push({ action, initial, transform: cropper.getTransform(), events: [...events], reads, outcome,
                        ready: cropper.ready, mounted: !!host.querySelector('.oe-cropper-viewport'),
                        preview: preview ? new DOMMatrix(getComputedStyle(preview).transform).e + ',' + new DOMMatrix(getComputedStyle(preview).transform).f : null })
                } finally { cropper.destroy(); host.remove() }
            }
            return receipts
        }, modulePath)
        const initial = { x: 0, y: 50, scale: 1, rotation: 0 }
        const edited = (x, y) => ({ ...initial, x, y })
        const expected = [
            ['plain', edited(12, 50), [edited(12, 50)], 'returned', true],
            ['nested', edited(12, 71), [edited(0, 71), edited(12, 71)], 'returned', true],
            ['explicit', edited(12, 71), [edited(25, 71), edited(12, 71)], 'returned', true],
            ['revert', edited(0, 71), [edited(25, 71), edited(0, 71)], 'returned', true],
            ['same', edited(12, 71), [edited(12, 71)], 'returned', true],
            ['unchanged', edited(0, 71), [edited(0, 71)], 'returned', true],
            ['throw', edited(0, 71), [edited(0, 71)], 'original', true],
            ['destroy', initial, ['destroy'], 'Cropper is destroyed', false],
            ['destroyAndThrow', initial, ['destroy'], 'original', false],
        ].map(([action, transform, events, outcome, ready]) => ({
            action, initial, transform, events, reads: 1, outcome, ready, mounted: ready,
            preview: ready ? transform.x + ',' + transform.y : null,
        }))
        assert.deepEqual(cases, expected)
    })
}

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`dialog toolbar and keyboard zoom preserve the measured content center (${modulePath})`, async page => {
        const cases = []
        for (const [mode, width, height] of [
            ['plain', 220, 180], ['border', 220, 180], ['border-box', 196, 156],
            ['fractional', 211.375, 185.625], ['dynamic', 239.5, 164.25],
        ]) {
            await page.evaluate(async ({ modulePath, mode }) => {
                const { CropperDialog } = await import(modulePath)
                const canvas = document.createElement('canvas')
                canvas.width = 400; canvas.height = 200
                const css = document.head.appendChild(document.createElement('style'))
                css.textContent = '.oe-cropper-viewport{' + ({
                    plain: '', border: 'border: 12px solid transparent',
                    'border-box': 'box-sizing: border-box; border: 12px solid transparent',
                    fractional: 'width: 211.375px !important; height: 185.625px !important',
                    dynamic: 'border: 6px solid transparent',
                })[mode] + '}'
                let context
                const dialog = new CropperDialog(canvas.toDataURL(), {
                    viewportSize: { width: 220, height: 180 },
                    initialTransform: { rotation: 15 },
                    limits: { minScale: 0.5, maxScale: 2, allowRotation: true },
                    customInteractions: [{ enabled: true, attach(ctx) { context = ctx }, detach() {} }],
                }).open()
                window.toolbarCenter = { dialog, css, get context() { return context } }
            }, { modulePath, mode })
            try {
                await page.waitForFunction(() => window.toolbarCenter.context
                    && !document.querySelector('.oe-cropper-btn--confirm').disabled)
                if (mode === 'dynamic') {
                    await page.evaluate(() => {
                        window.toolbarCenter.css.textContent = '.oe-cropper-viewport{border:6px solid transparent; width:239.5px!important; height:164.25px!important}'
                    })
                }
                await page.waitForFunction(({ width, height }) => {
                    const { viewportSize } = window.toolbarCenter.context
                    return viewportSize.width === width && viewportSize.height === height
                }, { width, height })
                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
                const read = () => page.evaluate(() => window.toolbarCenter.context.getTransform())
                const reset = () => page.getByRole('button', { name: 'Reset', exact: true }).click()
                const initial = await read(), results = {}
                await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
                results.in = await read()
                await reset()
                await page.getByRole('button', { name: 'Zoom out', exact: true }).click()
                results.out = await read()
                await reset()
                await page.getByRole('slider').focus()
                await page.keyboard.press('End')
                results.slider = await read()
                await reset()
                await page.getByRole('group', { name: 'Image crop area' }).focus()
                await page.keyboard.press('=')
                results.keyboard = await read()
                await reset()
                await page.getByRole('button', { name: 'Rotate right', exact: true }).click()
                results.rotate = await read()
                await reset()
                results.reset = await read()
                cases.push({ mode, width, height, initial, results })
            } finally { await page.evaluate(() => { window.toolbarCenter.dialog.destroy(); window.toolbarCenter.css.remove() }) }
        }
        // Model-space center independent of the integer/bordered DOM box.
        const failures = []
        for (const { mode, width, height, initial, results } of cases) {
            for (const [name, scale] of [['in', 1.1], ['out', .9], ['slider', 2], ['keyboard', 1.1], ['rotate', 1], ['reset', 1]]) {
                const ratio = scale / initial.scale
                const expected = { x: width / 2 - (width / 2 - initial.x) * ratio,
                    y: height / 2 - (height / 2 - initial.y) * ratio,
                    scale, rotation: initial.rotation + (name === 'rotate' ? 15 : 0) }
                if (!Object.keys(expected).every(key => Math.abs(results[name][key] - expected[key]) < 1e-8)) {
                    failures.push({ mode, name, actual: results[name], expected })
                }
            }
        }
        assert.equal(cases.length, 5)
        assert.deepEqual(failures, [])
    })
}


for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`optional constructor settings preserve fitted defaults and encoded output (${modulePath})`, async page => {
        const results = await page.evaluate(async path => {
            const { Cropper, CropperDialog } = await import(path)
            const records = []
            const frame = document.createElement('iframe')
            frame.style.cssText = 'width: 700px; height: 600px'
            document.body.append(frame)
            const doc = frame.contentDocument
            const css = doc.createElement('link')
            css.rel = 'stylesheet'; css.href = '/styles/cropper.css'
            await new Promise((resolve, reject) => {
                css.onload = resolve; css.onerror = reject; doc.head.append(css)
            })
            try {
                for (const owner of [document, doc]) for (const explicit of [false, true]) {
                    const sourceCanvas = owner.createElement('canvas')
                    sourceCanvas.width = 200; sourceCanvas.height = 100
                    const ctx = sourceCanvas.getContext('2d')
                    ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 200, 100)
                    const source = sourceCanvas.toDataURL()
                    const output = explicit
                        ? { width: 32, height: 24, format: 'image/png', quality: 0, fillColor: '#00ff00' }
                        : { width: undefined, height: undefined, format: 'image/png', quality: undefined, fillColor: undefined }
                    const limits = explicit
                        ? { minScale: 0.5, maxScale: 2, allowRotation: true }
                        : { minScale: undefined, maxScale: undefined, allowRotation: undefined }
                    const initialTransform = explicit
                        ? { x: 0, y: 0, scale: 1, rotation: 0 }
                        : { x: undefined, y: undefined, scale: undefined, rotation: undefined }
                    const options = { ownerDocument: owner, viewportSize: 160, shape: { type: 'free' },
                        interactions: [], output, limits, initialTransform }
                    const sample = async blob => {
                        const bitmap = await owner.defaultView.createImageBitmap(blob)
                        const result = owner.createElement('canvas')
                        result.width = bitmap.width; result.height = bitmap.height
                        const ctx = result.getContext('2d'); ctx.drawImage(bitmap, 0, 0)
                        bitmap.close()
                        return { size: [result.width, result.height], type: blob.type,
                            top: [...ctx.getImageData(result.width / 2, 1, 1, 1).data],
                            image: [...ctx.getImageData(result.width / 2, result.height / 4 + 1, 1, 1).data],
                            bottom: [...ctx.getImageData(result.width / 2, result.height - 2, 1, 1).data] }
                    }
                    const cropper = new Cropper({ ...options, source, container: owner.body })
                    try {
                        await new Promise((resolve, reject) => {
                            cropper.once('ready', resolve)
                            cropper.once('error', ({ error }) => reject(error))
                        })
                        const transform = cropper.getTransform()
                        cropper.setTransform({ x: 12, y: 14, scale: 2, rotation: 15 })
                        cropper.reset()
                        records.push({ kind: 'inline', explicit, transform, reset: cropper.getTransform(),
                            output: await sample(await cropper.crop()) })
                    } finally { cropper.destroy() }
                    let context
                    const dialog = new CropperDialog(source, { ...options, customInteractions: [
                        { enabled: true, attach(ctx) { context = ctx }, detach() {} },
                    ] }).open()
                    try {
                        const confirm = dialog.element.querySelector('.oe-cropper-btn--confirm')
                        for (let frame = 0; frame < 60 && confirm.disabled && dialog.state === 'open'; frame++) {
                            await new Promise(resolve => owner.defaultView.requestAnimationFrame(resolve))
                        }
                        if (confirm.disabled) throw new Error('dialog is not ready')
                        const transform = context.getTransform()
                        confirm.click()
                        records.push({ kind: 'dialog', explicit, transform, output: await sample(await dialog.result) })
                    } finally { dialog.destroy() }
                }
            } finally { frame.remove() }
            return records
        }, modulePath)
        assert.equal(results.length, 8)
        for (const result of results) {
            const expected = { x: 0, y: result.explicit ? 0 : 40, scale: 1, rotation: 0 }
            assert.deepEqual(result.transform, expected)
            if (result.kind === 'inline') assert.deepEqual(result.reset, expected)
            assert.deepEqual(result.output, result.explicit ? {
                size: [32, 24], type: 'image/png', top: [255, 0, 0, 255], image: [255, 0, 0, 255], bottom: [0, 255, 0, 255],
            } : {
                size: [512, 512], type: 'image/png', top: [0, 0, 0, 255], image: [255, 0, 0, 255], bottom: [0, 0, 0, 255],
            })
        }
    })
}

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`native drag respects consumed movement without catching up on resume (${modulePath})`, async page => {
        for (const scale of [[1, 1], [1.5, .5]]) {
            const origin = await page.evaluate(async ({ modulePath, scale }) => {
                const { Cropper } = await import(modulePath)
                const host = document.createElement('div')
                Object.assign(host.style, { position: 'fixed', left: '50px', top: '50px',
                    transform: `scale(${scale.join(',')})`, transformOrigin: '0 0' })
                document.body.append(host)
                const source = document.createElement('canvas')
                source.width = source.height = 200
                source.getContext('2d').fillRect(0, 0, 200, 200)
                const cropper = new Cropper({ source: source.toDataURL(), container: host,
                    viewportSize: 200, shape: { type: 'free' } })
                await new Promise((resolve, reject) => {
                    cropper.once('ready', resolve)
                    cropper.once('error', ({ error }) => reject(error))
                })
                const events = [], changes = []
                const fixture = { cropper, host, events, changes, consumeMove: false, consumeRelease: false }
                cropper.on('change', ({ transform }) => changes.push(transform))
                host.addEventListener('pointermove', event => {
                    if (fixture.consumeMove) event.preventDefault()
                }, { capture: true })
                host.addEventListener('pointerup', event => {
                    if (fixture.consumeRelease) event.preventDefault()
                }, { capture: true })
                for (const type of ['pointermove', 'pointerup']) {
                    cropper.element.addEventListener(type, event => {
                        events.push({ type, trusted: event.isTrusted, prevented: event.defaultPrevented,
                            captured: cropper.element.hasPointerCapture(event.pointerId), buttons: event.buttons })
                    })
                }
                window.consumedDrag = fixture
                const image = cropper.element.querySelector('img').getBoundingClientRect()
                return { x: image.x, y: image.y }
            }, { modulePath, scale })
            const move = (x, y) => page.mouse.move(origin.x + x * scale[0], origin.y + y * scale[1])
            const read = () => page.evaluate(() => {
                const { cropper, changes, events } = consumedDrag
                const image = cropper.element.querySelector('img').getBoundingClientRect()
                return { transform: cropper.getTransform(), changes: changes.length,
                    event: events.at(-1), image: { x: image.x, y: image.y } }
            })
            const check = (receipt, x, y, changes) => {
                assert.deepEqual(receipt.transform, { x, y, scale: 1, rotation: 0 })
                assert.equal(receipt.changes, changes)
                assert.ok(Math.abs(receipt.image.x - origin.x - x * scale[0]) < .06)
                assert.ok(Math.abs(receipt.image.y - origin.y - y * scale[1]) < .06)
            }
            try {
                await move(50, 50)
                await page.mouse.down()
                await move(70, 60)
                const first = await read()
                check(first, 20, 10, 1)
                assert.deepEqual(first.event, { type: 'pointermove', trusted: true, prevented: false, captured: true, buttons: 1 })
                await page.evaluate(() => { consumedDrag.consumeMove = true })
                for (const [x, y] of [[110, 80], [120, 90]]) {
                    await move(x, y)
                    const canceled = await read()
                    check(canceled, 20, 10, 1)
                    assert.deepEqual(canceled.event, { type: 'pointermove', trusted: true, prevented: true, captured: true, buttons: 1 })
                }
                await page.evaluate(() => { consumedDrag.consumeMove = false })
                await move(130, 100)
                check(await read(), 30, 20, 2)
                await page.evaluate(() => { consumedDrag.consumeRelease = true })
                await page.mouse.up()
                const released = await read()
                check(released, 30, 20, 2)
                assert.deepEqual(released.event, { type: 'pointerup', trusted: true, prevented: true, captured: false, buttons: 0 })
                await move(150, 120)
                check(await read(), 30, 20, 2)
                await page.evaluate(() => { consumedDrag.consumeRelease = false })
                await page.mouse.down()
                await move(160, 130)
                check(await read(), 40, 30, 3)
                await page.mouse.up()
                await move(170, 140)
                check(await read(), 40, 30, 3)
            } finally {
                await page.evaluate(() => {
                    const { cropper, host } = consumedDrag
                    cropper.destroy(); host.remove()
                })
            }
        }
    })
}

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) for (const tag of ['audio', 'video']) {
    testInBrowser(`native media controls in custom masks do not pan the crop (${tag}, ${modulePath})`, async page => {
        await page.evaluate(async ({ modulePath, tag }) => {
            const { Cropper, FreeShape } = await import(modulePath)
            class MediaMask extends FreeShape {
                renderMask(size, doc) {
                    const mask = super.renderMask(size, doc)
                    const media = mask.appendChild(doc.createElement(tag))
                    media.controls = true
                    media.tabIndex = 0
                    media.volume = 0.5
                    // A one-second, silent PCM file generated entirely in the fixture.
                    const wav = new Uint8Array(44 + 8000).fill(128)
                    wav.set([82,73,70,70,100,31,0,0,87,65,86,69,102,109,116,32,16,0,0,0,
                        1,0,1,0,64,31,0,0,64,31,0,0,1,0,8,0,100,97,116,97,64,31,0,0])
                    media.src = 'data:audio/wav;base64,' + btoa(String.fromCharCode(...wav))
                    return mask
                }
            }
            const cropper = new Cropper({
                source: document.createElement('canvas').toDataURL(), container: document.body,
                shapeStrategy: new MediaMask(), interactions: ['keyboard'],
            })
            window.mediaMaskCropper = cropper
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
        }, { modulePath, tag })
        try {
            const cropper = () => page.evaluate(() => window.mediaMaskCropper.getTransform())
            const media = page.locator(tag + '[controls]')
            await page.waitForFunction(tag => document.querySelector(tag + '[controls]').readyState >= 2, tag)
            const initial = await cropper()
            await media.focus()
            await page.keyboard.press('ArrowDown')
            assert.ok(await media.evaluate(media => media.volume < 0.5), tag + ' keeps its native volume key')
            assert.deepEqual(await cropper(), initial)
            await page.evaluate(() => window.mediaMaskCropper.element.focus())
            await page.keyboard.press('ArrowDown')
            assert.equal((await cropper()).y, initial.y + 10)
        } finally { await page.evaluate(() => window.mediaMaskCropper.destroy()) }
    })
}

testInBrowser('blank translations do not remove the native names of crop dialog actions', async page => {
    await page.evaluate(async () => {
        const { CropperDialog } = await import('/src/index.js')
        const source = document.createElement('canvas')
        source.width = source.height = 32
        source.getContext('2d').fillRect(0, 0, 32, 32)
        window.labelDialog = new CropperDialog(source.toDataURL(), {
            limits: { allowRotation: true },
            locale: {
                confirm: ' ', cancel: '', zoomIn: '', zoomOut: ' ',
                rotateLeft: ' ', rotateRight: '', reset: '',
            },
            confirmText: ' ', cancelText: '',
        }).open()
    })
    await page.waitForFunction(() => !document.querySelector('.oe-cropper-btn--confirm').disabled)
    for (const name of ['Zoom out', 'Zoom in', 'Rotate left', 'Rotate right', 'Reset', 'Cancel', 'Apply']) {
        assert.equal(await page.getByRole('button', { name, exact: true }).count(), 1, name)
    }
    assert.equal(await page.getByRole('slider', { name: 'Zoom out / Zoom in', exact: true }).count(), 1)
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    assert.equal(await page.evaluate(() => window.labelDialog.result), null)
})

for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser('renderer default height matches its captured width (' + entry + ')', async page => {
        const result = await page.evaluate(async entry => {
            const { Renderer, TransformState } = await import(entry)
            const canvas = document.createElement('canvas')
            canvas.width = canvas.height = 30
            const context = canvas.getContext('2d')
            context.fillStyle = '#008000'
            context.fillRect(0, 0, 30, 30)
            const image = new Image()
            image.src = canvas.toDataURL()
            await image.decode()
            const render = (config) => new Renderer().render({
                image,
                transform: new TransformState(),
                clipRegion: { type: 'rect', cx: 15, cy: 15, rx: 15, ry: 15 },
                fitScale: 1,
                outputConfig: config,
            })
            const outcomes = []
            for (const height of [undefined, 18]) {
                let reads = 0
                const config = {
                    get width() { reads++; return reads === 1 ? 24 : 36 },
                    height, format: 'image/png',
                }
                const blob = await render(config)
                const bitmap = await createImageBitmap(blob)
                outcomes.push([reads, bitmap.width, bitmap.height, blob.type])
                bitmap.close()
            }
            return outcomes
        }, entry)
        assert.deepEqual(result, [
            [1, 24, 24, 'image/png'],
            [1, 24, 18, 'image/png'],
        ])
    })
}

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) for (const tag of ['audio', 'video']) {
    testInBrowser(`native media masks retain pointer ownership (${tag}, ${modulePath})`, async page => {
        await page.evaluate(async ({ modulePath, tag }) => {
            const { Cropper, FreeShape } = await import(modulePath)
            let videoURL = null
            if (tag === 'video') {
                const frames = document.createElement('canvas')
                frames.width = 160; frames.height = 90
                const paint = frames.getContext('2d')
                paint.fillStyle = 'green'; paint.fillRect(0, 0, 160, 90)
                const stream = frames.captureStream(20)
                const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
                const chunks = []
                recorder.ondataavailable = event => chunks.push(event.data)
                const done = new Promise((resolve, reject) => {
                    recorder.onstop = resolve; recorder.onerror = reject
                })
                recorder.start()
                const timer = setInterval(() => {
                    paint.fillStyle = paint.fillStyle === '#008000' ? 'blue' : 'green'
                    paint.fillRect(0, 0, 160, 90)
                }, 45)
                try {
                    await new Promise(resolve => setTimeout(resolve, 600))
                    recorder.stop()
                    await done
                    videoURL = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }))
                    window.mediaPointerURL = videoURL
                } finally {
                    clearInterval(timer)
                    stream.getTracks().forEach(track => track.stop())
                }
            }
            class MediaMask extends FreeShape {
                renderMask(size, doc) {
                    const mask = super.renderMask(size, doc)
                    const media = mask.appendChild(doc.createElement(tag))
                    media.controls = true
                    media.preload = 'auto'
                    media.style.cssText = 'position:absolute;top:20px;left:20px;width:300px;pointer-events:auto;'
                    if (tag === 'video') {
                        media.style.height = '180px'
                        media.src = videoURL
                    } else {
                        const wav = new Uint8Array(44 + 8000).fill(128)
                        wav.set([82,73,70,70,100,31,0,0,87,65,86,69,102,109,116,32,16,0,0,0,
                            1,0,1,0,64,31,0,0,64,31,0,0,1,0,8,0,100,97,116,97,64,31,0,0])
                        media.src = 'data:audio/wav;base64,' + btoa(String.fromCharCode(...wav))
                    }
                    return mask
                }
            }
            const cropper = new Cropper({
                source: document.createElement('canvas').toDataURL(), container: document.body,
                shapeStrategy: new MediaMask(), interactions: ['drag'],
            })
            window.mediaPointerCropper = cropper
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
        }, { modulePath, tag })
        try {
            const read = () => page.evaluate(() => window.mediaPointerCropper.getTransform())
            const media = page.locator(tag + '[controls]')
            await page.waitForFunction(tag => document.querySelector(tag + '[controls]').readyState >= 2, tag, { timeout: 8000 })
            const box = await media.boundingBox()
            const x = box.x + 120
            const y = tag === 'video' ? box.y + 70 : box.y + box.height - 18
            assert.equal(await page.evaluate(({ x, y, tag }) => document.elementFromPoint(x, y)?.localName === tag,
                { x, y, tag }), true)
            const initial = await read()
            await page.mouse.move(x, y)
            await page.mouse.down()
            await page.mouse.move(x + 45, y, { steps: 4 })
            const during = await read()
            await page.mouse.up()
            assert.deepEqual(during, initial)
            assert.deepEqual(await read(), initial)

            const viewport = await page.locator('.oe-cropper-viewport').boundingBox()
            const px = viewport.x + 80, py = viewport.y + viewport.height - 25
            await page.mouse.move(px, py)
            await page.mouse.down()
            await page.mouse.move(px + 30, py)
            await page.mouse.up()
            assert.equal((await read()).x, initial.x + 30)
            if (tag === 'video') {
                // A video used only as decorative mask content is not a
                // native controller, so ordinary panning still works.
                await media.evaluate(element => { element.controls = false })
                await page.mouse.move(x, y)
                await page.mouse.down()
                await page.mouse.move(x + 25, y)
                await page.mouse.up()
                assert.equal((await read()).x, initial.x + 55)
            }
        } finally { await page.evaluate(() => {
            window.mediaPointerCropper.destroy()
            if (window.mediaPointerURL) URL.revokeObjectURL(window.mediaPointerURL)
        }) }
    })
}

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser('failed interaction rollback detaches each resource once under reentrant destroy (' + modulePath + ')', async page => {
        const results = await page.evaluate(async modulePath => {
            const { Cropper, FreeShape } = await import(modulePath)
            const results = []
            for (const destroyDuringDetach of [false, true]) {
                const host = document.createElement('div')
                document.body.append(host)
                const trace = []
                let active = 0
                let cropper
                const error = new Error('Interaction attachment failed')
                const handler = (name, fails = false) => ({
                    enabled: true,
                    attach() {
                        active++
                        trace.push('attach:' + name)
                        if (fails) throw error
                    },
                    detach() {
                        active--
                        trace.push('detach:' + name)
                        if (name === 'second' && destroyDuringDetach) cropper.destroy()
                    },
                })
                class Shape extends FreeShape {
                    destroy() { if (host.querySelector('.oe-cropper-mask')) trace.push('shape:destroy'); super.destroy() }
                }
                cropper = new Cropper({
                    source: document.createElement('canvas').toDataURL(), container: host,
                    shapeStrategy: new Shape(), interactions: [],
                    customInteractions: [handler('first'), handler('second'), handler('failed', true)],
                })
                let sameError
                await new Promise(resolve => {
                    cropper.on('ready', () => trace.push('ready'))
                    cropper.on('destroy', () => { trace.push('destroy'); if (destroyDuringDetach) resolve() })
                    cropper.on('error', ({ error: cause }) => {
                        sameError = cause === error
                        trace.push('error')
                        if (!destroyDuringDetach) resolve()
                    })
                })
                cropper.destroy()
                cropper.destroy()
                results.push({
                    active, trace, sameError: sameError ?? null,
                    remaining: host.childElementCount, ready: cropper.ready, elementReleased: cropper.element === null,
                })
                host.remove()
            }
            return results
        }, modulePath)
        for (const [index, result] of results.entries()) {
            assert.deepEqual(result, {
                active: 0,
                trace: [
                    'attach:first', 'attach:second', 'attach:failed',
                    'detach:failed', 'detach:second', 'detach:first', 'shape:destroy',
                    ...(index === 0 ? ['error'] : []), 'destroy',
                ],
                sameError: index === 0 ? true : null, remaining: 0, ready: false, elementReleased: true,
            })
        }
    })
}

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser('native toolbar action receiver matches the public callback contract (' + modulePath + ')', async page => {
        await page.evaluate(async modulePath => {
            const { Toolbar } = await import(modulePath)
            const toolbar = new Toolbar({ limits: { minScale: 0.5, maxScale: 2, allowRotation: true } })
            const actions = [], arrowActions = [], observer = { actions: [], action(name) { this.actions.push(name) } }
            toolbar.onAction = function (action, value) {
                actions.push([this === toolbar, action, value ?? null])
            }
            const original = toolbar.onAction
            document.body.append(toolbar.element)
            window.toolbarReceiver = { toolbar, actions, arrowActions, observer, original }
        }, modulePath)
        try {
            const zoom = page.getByRole('button', { name: 'Zoom in', exact: true })
            const slider = page.getByRole('slider')
            await zoom.click()
            await slider.focus()
            await page.keyboard.press('ArrowRight')
            const sliderValue = Number(await slider.inputValue())
            assert.ok(sliderValue > 1)
            await page.evaluate(() => {
                const { toolbar, observer } = window.toolbarReceiver
                toolbar.onAction = observer.action.bind(observer)
            })
            await page.getByRole('button', { name: 'Rotate left', exact: true }).click()
            await page.evaluate(() => {
                const { toolbar, arrowActions } = window.toolbarReceiver
                toolbar.onAction = action => arrowActions.push(action)
            })
            await page.getByRole('button', { name: 'Rotate right', exact: true }).click()
            await page.evaluate(() => {
                const { toolbar, original } = window.toolbarReceiver
                toolbar.onAction = original
            })
            await page.getByRole('button', { name: 'Reset', exact: true }).click()
            assert.deepEqual(await page.evaluate(() => {
                const { actions, arrowActions, observer } = window.toolbarReceiver
                return { actions, bound: observer.actions, arrowActions }
            }), {
                actions: [[true, 'zoomIn', null], [true, 'zoom', sliderValue], [true, 'reset', null]],
                bound: ['rotateLeft'], arrowActions: ['rotateRight'],
            })
        } finally { await page.evaluate(() => window.toolbarReceiver.toolbar.destroy()) }
        assert.equal(await page.evaluate(() => window.toolbarReceiver.toolbar.onAction), null)
    })
}

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser('component theme colors keep their cropper-token precedence (' + modulePath + ')', async page => {
        const results = await page.evaluate(async modulePath => {
            const { Cropper, CropperDialog, cropperStylesUrl } = await import(modulePath)
            const stylesheet = document.createElement('link')
            stylesheet.rel = 'stylesheet'
            stylesheet.href = cropperStylesUrl
            await new Promise((resolve, reject) => {
                stylesheet.onload = resolve
                stylesheet.onerror = reject
                document.head.append(stylesheet)
            })
            document.querySelectorAll('link[rel="stylesheet"]').forEach(link => {
                if (link !== stylesheet) link.remove()
            })
            const source = document.createElement('canvas').toDataURL()
            const output = []
            const project = {
                '--oe-card': 'rgb(21, 22, 23)',
                '--oe-text-1': 'rgb(24, 25, 26)',
                '--oe-text-2': 'rgb(27, 28, 29)',
                '--oe-border': 'rgb(30, 31, 32)',
                '--oe-surface-2': 'rgb(33, 34, 35)',
            }
            const custom = {
                '--oe-cropper-dialog-bg': 'rgb(11, 12, 13)',
                '--oe-cropper-text': 'rgb(14, 15, 16)',
                '--oe-cropper-text-muted': 'rgb(17, 18, 19)',
                '--oe-cropper-border': 'rgb(40, 41, 42)',
                '--oe-cropper-surface': 'rgb(43, 44, 45)',
                '--oe-cropper-mask-color': 'rgba(46, 47, 48, 0.4)',
                '--oe-cropper-btn-hover': 'rgba(49, 50, 51, 0.3)',
            }
            const apply = (host, tokens) => Object.entries(tokens).forEach(([name, value]) => host.style.setProperty(name, value))
            for (const theme of ['dark', 'light', 'ambient-light']) {
                for (const mode of ['default', 'project', 'custom']) {
                    const host = document.createElement('main')
                    document.body.append(host)
                    if (theme === 'ambient-light') host.classList.add('oe-theme-light')
                    if (mode !== 'default') apply(host, project)
                    if (mode === 'custom') apply(host, custom)
                    const options = { theme: theme === 'light' ? 'light' : 'dark', viewportSize: 128,
                        shape: { type: 'rectangle', aspectRatio: 2 } }
                    const dialog = new CropperDialog(source, options).open(host)
                    const inline = new Cropper({ ...options, source, container: host })
                    try {
                        await new Promise((resolve, reject) => {
                            inline.once('ready', resolve)
                            inline.once('error', ({ error }) => reject(error))
                        })
                        while (dialog.element.querySelector('.oe-cropper-btn--confirm').disabled) {
                            await new Promise(resolve => requestAnimationFrame(resolve))
                        }
                        const find = selector => dialog.element.querySelector(selector)
                        const style = selector => getComputedStyle(find(selector))
                        output.push({
                            theme, mode,
                            background: style('.oe-cropper-dialog').backgroundColor,
                            text: style('.oe-cropper-title').color,
                            muted: style('.oe-cropper-toolbar__btn--zoom-in').color,
                            border: style('.oe-cropper-toolbar__slider').backgroundColor,
                            surface: style('.oe-cropper-toolbar__group').backgroundColor,
                            mask: style('.oe-cropper-mask--rect').backgroundColor,
                            inlineMask: getComputedStyle(inline.element.querySelector('.oe-cropper-mask--rect')).backgroundColor,
                            hover: getComputedStyle(dialog.element).getPropertyValue('--_btn-hover').trim(),
                        })
                    } finally { inline.destroy(); dialog.destroy(); host.remove() }
                }
            }
            return output
        }, modulePath)
        for (const result of results) {
            const { theme, mode } = result
            const light = theme !== 'dark'
            const custom = mode === 'custom'
            const project = mode === 'project'
            const mask = custom ? 'rgba(46, 47, 48, 0.4)' : light ? 'rgba(0, 0, 0, 0.5)' : 'rgba(0, 0, 0, 0.6)'
            assert.deepEqual(result, {
                theme, mode,
                background: custom ? 'rgb(11, 12, 13)' : project ? 'rgb(21, 22, 23)' : light ? 'rgb(255, 255, 255)' : 'rgb(26, 26, 26)',
                text: custom ? 'rgb(14, 15, 16)' : project ? 'rgb(24, 25, 26)' : light ? 'rgb(26, 26, 26)' : 'rgb(229, 229, 229)',
                muted: custom ? 'rgb(17, 18, 19)' : project ? 'rgb(27, 28, 29)' : light ? 'rgb(102, 102, 102)' : 'rgb(170, 170, 170)',
                border: custom ? 'rgb(40, 41, 42)' : project ? 'rgb(30, 31, 32)' : light ? 'rgb(221, 221, 221)' : 'rgb(51, 51, 51)',
                surface: custom ? 'rgb(43, 44, 45)' : project ? 'rgb(33, 34, 35)' : light ? 'rgb(245, 245, 245)' : 'rgb(37, 37, 37)',
                mask, inlineMask: mask,
                hover: custom ? 'rgba(49, 50, 51, 0.3)' : light ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.1)',
            })
        }
    })
}

for (const modulePath of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser('standalone toolbar receives its own visible default and themed controls (' + modulePath + ')', async page => {
        const results = await page.evaluate(async modulePath => {
            const { Toolbar, CropperDialog, cropperStylesUrl } = await import(modulePath)
            const stylesheet = document.createElement('link')
            stylesheet.rel = 'stylesheet'
            stylesheet.href = cropperStylesUrl
            await new Promise((resolve, reject) => {
                stylesheet.onload = resolve
                stylesheet.onerror = reject
                document.head.append(stylesheet)
            })
            document.querySelectorAll('link[rel="stylesheet"]').forEach(link => {
                if (link !== stylesheet) link.remove()
            })
            const source = document.createElement('canvas').toDataURL()
            const read = toolbar => ({
                surface: getComputedStyle(toolbar.querySelector('.oe-cropper-toolbar__group')).backgroundColor,
                track: getComputedStyle(toolbar.querySelector('input[type="range"]')).backgroundColor,
                button: getComputedStyle(toolbar.querySelector('.oe-cropper-toolbar__btn--zoom-in')).color,
                accent: getComputedStyle(toolbar).getPropertyValue('--_accent').trim(),
                hover: getComputedStyle(toolbar).getPropertyValue('--_btn-hover').trim(),
            })
            const results = []
            for (const theme of ['dark', 'light']) {
                for (const customized of [false, true]) {
                    const host = document.createElement('section')
                    document.body.append(host)
                    if (theme === 'light') host.classList.add('oe-theme-light')
                    if (customized) {
                        Object.entries({
                            '--oe-cropper-surface': 'rgb(41, 42, 43)',
                            '--oe-cropper-border': 'rgb(51, 52, 53)',
                            '--oe-cropper-text-muted': 'rgb(61, 62, 63)',
                            '--oe-cropper-accent': 'rgb(71, 72, 73)',
                            '--oe-cropper-btn-hover': 'rgba(81, 82, 83, 0.4)',
                        }).forEach(([name, value]) => host.style.setProperty(name, value))
                    }
                    const limits = { minScale: 0.5, maxScale: 2, allowRotation: true }
                    const toolbar = new Toolbar({ limits })
                    host.append(toolbar.element)
                    const dialog = new CropperDialog(source, { limits, theme, viewportSize: 128 }).open(host)
                    try {
                        results.push({
                            theme, customized, standalone: read(toolbar.element),
                            modal: read(dialog.element.querySelector('.oe-cropper-toolbar')),
                        })
                    } finally { toolbar.destroy(); dialog.destroy(); host.remove() }
                }
            }
            return results
        }, modulePath)
        for (const { theme, customized, standalone, modal } of results) {
            const expected = customized ? {
                surface: 'rgb(41, 42, 43)', track: 'rgb(51, 52, 53)', button: 'rgb(61, 62, 63)',
                accent: 'rgb(71, 72, 73)', hover: 'rgba(81, 82, 83, 0.4)',
            } : theme === 'light' ? {
                surface: 'rgb(245, 245, 245)', track: 'rgb(221, 221, 221)', button: 'rgb(102, 102, 102)',
                accent: '#4357b4', hover: 'rgba(0, 0, 0, 0.08)',
            } : {
                surface: 'rgb(37, 37, 37)', track: 'rgb(51, 51, 51)', button: 'rgb(170, 170, 170)',
                accent: '#4357b4', hover: 'rgba(255, 255, 255, 0.1)',
            }
            assert.deepEqual(modal, expected)
            assert.deepEqual(standalone, expected, JSON.stringify({ theme, customized }))
        }
    })
}

for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    for (const scenario of ['checked', 'unchecked', 'disabled', 'hidden', 'ordinary', 'only-ordinary', 'distinct-forms', 'unnamed']) {
        testInBrowser(`positive custom radio groups retain one sequential tab stop (${entry}, ${scenario})`, async page => {
            await page.evaluate(async ({ entry, scenario }) => {
                const { CropperDialog } = await import(entry)
                const source = document.createElement('canvas')
                source.width = source.height = 64
                const opener = document.body.appendChild(document.createElement('button'))
                opener.textContent = 'Open radio fixture'; opener.id = 'radio-opener'
                const outside = document.body.appendChild(document.createElement('button'))
                outside.textContent = 'Outside the modal'; outside.tabIndex = 3; outside.id = 'radio-outside'
                opener.focus()
                let mask
                const shapeStrategy = {
                    renderMask(_size, doc) {
                        mask = doc.createElement('div')
                        mask.style.cssText = 'position:absolute;inset:0;display:flex;align-items:flex-start;gap:4px'
                        for (const [id, tabIndex] of [['before', 1], ['a', 2], ['b', 2], ['c', 2], ['after', 4]]) {
                            const control = doc.createElement(['before', 'after'].includes(id) ? 'button' : 'input')
                            control.id = `radio-${id}`; control.tabIndex = tabIndex
                            if (control.localName === 'input') {
                                control.type = 'radio'
                                if (scenario !== 'unnamed') control.name = 'choice'
                                control.checked = id === 'b' && scenario !== 'unchecked'
                                if (scenario === 'only-ordinary') control.tabIndex = 0
                                if (id === 'b') {
                                    if (scenario === 'disabled') control.disabled = true
                                    if (scenario === 'hidden') control.hidden = true
                                    if (scenario === 'ordinary') control.tabIndex = 0
                                }
                            } else control.textContent = id
                            if (scenario === 'distinct-forms' && id === 'c') {
                                const form = doc.createElement('form'); form.append(control); mask.append(form)
                            } else mask.append(control)
                        }
                        return mask
                    },
                    getClipRegion: size => ({ type: 'rect', cx: size.width / 2, cy: size.height / 2, rx: size.width / 2, ry: size.height / 2 }),
                    update() {}, destroy() { mask?.remove() },
                }
                const dialog = new CropperDialog(source.toDataURL(), { toolbar: false, viewportSize: 200, shapeStrategy }).open()
                window.radioTabFixture = { dialog, opener, outside }
            }, { entry, scenario })
            await page.waitForFunction(() => !document.querySelector('.oe-cropper-btn--confirm').disabled)
            const expectFocus = async name => {
                assert.equal(await page.evaluate(() => {
                    const active = document.activeElement
                    return active.id || active.getAttribute('aria-label') || active.textContent.trim()
                }), name, scenario)
            }
            const press = async (key, destination) => {
                await page.keyboard.press(key); await expectFocus(destination)
            }
            try {
                const ordinaryGroup = ['ordinary', 'only-ordinary'].includes(scenario)
                const radioStops = ordinaryGroup ? [] : scenario === 'distinct-forms' ? ['radio-b', 'radio-c']
                    : scenario === 'unnamed' ? ['radio-a', 'radio-b', 'radio-c']
                    : scenario === 'checked' ? ['radio-b'] : ['radio-a']
                const order = ['radio-before', ...radioStops, 'radio-after', 'Image crop area',
                    ...(ordinaryGroup ? ['radio-b'] : []), 'Cancel', 'Apply']
                for (const stop of order) await press('Tab', stop)
                await press('Tab', order[0])
                for (const stop of order.toReversed()) await press('Shift+Tab', stop)
                if (scenario === 'checked') {
                    // A skipped control can still be focused programmatically.
                    await page.locator('#radio-a').focus()
                    await press('Tab', 'radio-b')
                    await page.locator('#radio-c').focus()
                    await press('Shift+Tab', 'radio-b')
                    await press('ArrowRight', 'radio-c')
                    assert.equal(await page.locator('#radio-c').evaluate(el => el.checked), true)
                    await press('Tab', 'radio-after')
                    await press('Shift+Tab', 'radio-c')
                    await press('Shift+Tab', 'radio-before')
                }
                await page.keyboard.press('Escape')
                assert.deepEqual(await page.evaluate(async () => ({ result: await window.radioTabFixture.dialog.result,
                    restored: document.activeElement.id })), { result: null, restored: 'radio-opener' })
            } finally {
                await page.evaluate(() => {
                    const { dialog, opener, outside } = window.radioTabFixture
                    dialog.destroy(); opener.remove(); outside.remove()
                })
            }
        })
    }
}

for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    for (const nativeTouch of [true, false]) {
        testInBrowser(`touch ownership follows enabled crop interactions (${entry}, native=${nativeTouch})`, async page => {
            await page.setViewportSize({ width: 600, height: 650 })
            await page.evaluate(() => {
                document.body.style.cssText = 'height:2400px;margin:0;padding:0'
                document.querySelector('#result').style.display = 'none'
            })
            const session = await page.context().newCDPSession(page)
            const cases = nativeTouch ? [[], ['keyboard'], ['wheel'], ['keyboard', 'wheel']]
                : [undefined, ['drag'], ['pinch'], 'custom']
            try {
                for (const interactions of cases) {
                    const before = await page.evaluate(async ({ entry, interactions }) => {
                        const { Cropper } = await import(entry)
                        window.scrollTo(0, 0)
                        const source = document.createElement('canvas'); source.width = source.height = 300
                        const host = document.body.appendChild(document.createElement('main'))
                        host.style.cssText = 'margin-top:60px;width:300px;height:300px'
                        let attached = 0
                        const customInteractions = interactions === 'custom' ? [{ enabled: true,
                            attach() { attached++ }, detach() {} }] : []
                        const cropper = new Cropper({ source: source.toDataURL(), container: host, viewportSize: 300,
                            interactions: interactions === 'custom' ? [] : interactions, customInteractions })
                        await new Promise((resolve, reject) => {
                            cropper.once('ready', resolve); cropper.once('error', ({ error }) => reject(error))
                        })
                        const trusted = []
                        cropper.element.addEventListener('touchstart', event => trusted.push(event.isTrusted))
                        window.touchPolicyFixture = { cropper, host, trusted }
                        return { transform: cropper.getTransform(), touchAction: getComputedStyle(cropper.element).touchAction, attached }
                    }, { entry, interactions })
                    const viewport = page.getByRole('group', { name: 'Image crop area' })
                    try {
                        const box = await viewport.boundingBox()
                        const x = box.x + box.width / 2, y = box.y + box.height - 20
                        const touch = (type, points) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points })
                        await touch('touchStart', [{ x, y, id: 1 }])
                        for (let step = 1; step <= 12; step++) {
                            await touch('touchMove', [{ x, y: y - 15 * step, id: 1 }])
                            await page.waitForTimeout(17)
                        }
                        await touch('touchEnd', [])
                        await page.waitForTimeout(250)
                        const after = await page.evaluate(() => ({ scroll: window.scrollY,
                            transform: window.touchPolicyFixture.cropper.getTransform(), trusted: window.touchPolicyFixture.trusted }))
                        const label = JSON.stringify(interactions)
                        assert.deepEqual(after.trusted, [true], label)
                        if (nativeTouch) {
                            assert.ok(after.scroll > 80, `${label} touch swipe should scroll the page; actual ${after.scroll}`)
                            assert.deepEqual(after.transform, before.transform, label)
                            assert.equal(before.touchAction, 'auto', label)
                            await page.evaluate(() => window.scrollTo(0, 0))
                            if (interactions.includes('keyboard')) {
                                await viewport.focus()
                                await page.keyboard.press('ArrowRight')
                                assert.equal(await page.evaluate(() => window.touchPolicyFixture.cropper.getTransform().x), 10)
                            }
                            if (interactions.includes('wheel')) {
                                await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
                                await page.mouse.wheel(0, -80)
                                await page.waitForFunction(() => window.touchPolicyFixture.cropper.getTransform().scale > 1)
                                assert.equal(await page.evaluate(() => window.touchPolicyFixture.cropper.getTransform().scale), 1.08)
                            }
                        } else {
                            assert.equal(after.scroll, 0, label)
                            assert.equal(before.touchAction, 'none', label)
                            if (interactions === undefined || interactions.includes('drag')) {
                                assert.equal(after.transform.y, -180, label)
                            } else assert.deepEqual(after.transform, before.transform, label)
                            assert.equal(before.attached, interactions === 'custom' ? 1 : 0)
                        }
                    } finally {
                        await page.evaluate(() => {
                            const { cropper, host } = window.touchPolicyFixture
                            cropper.destroy(); host.remove(); window.scrollTo(0, 0)
                        })
                        await page.waitForTimeout(100)
                    }
                }
            } finally { await session.detach() }
        }, { hasTouch: true })
    }
}

for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`preview and export remain pixel-consistent under generic host image max sizes (${entry})`, async page => {
        if (entry.startsWith('/dist/')) await page.evaluate(() => new Promise((resolve, reject) => {
            const link = document.querySelector('link[rel="stylesheet"]')
            link.addEventListener('load', resolve, { once: true }); link.addEventListener('error', reject, { once: true })
            link.href = '/dist/styles/cropper.css'
        }))
        const samplePoints = [[40, 20], [80, 80], [120, 145], [160, 180]]
        const colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]]
        for (const [width, height] of [[100, 100], [100, 160], [160, 100]]) {
            for (const hostStyle of ['none', 'physical', 'logical']) {
                const geometry = await page.evaluate(async ({ entry, width, height, hostStyle }) => {
                    const { Cropper } = await import(entry)
                    const style = document.head.appendChild(document.createElement('style'))
                    style.textContent = hostStyle === 'physical' ? 'img{max-width:100%;max-height:100%;height:auto}'
                        : hostStyle === 'logical' ? 'img{max-inline-size:100%;max-block-size:100%;height:auto}' : ''
                    const source = document.createElement('canvas'); source.width = width; source.height = height
                    const ctx = source.getContext('2d')
                    for (const [index, color] of ['#f00', '#0f0', '#00f', '#ff0'].entries()) {
                        ctx.fillStyle = color; ctx.fillRect(0, index * height / 4, width, height / 4)
                    }
                    const host = document.body.appendChild(document.createElement('main')); host.style.width = '200px'
                    const outside = document.body.appendChild(document.createElement('div')); outside.style.cssText = 'width:100px;height:80px'
                    const externalImage = outside.appendChild(document.createElement('img'))
                    externalImage.style.cssText = 'width:200px;height:200px'; externalImage.src = source.toDataURL()
                    await externalImage.decode()
                    const cropper = new Cropper({ source: source.toDataURL(), container: host, viewportSize: 200,
                        interactions: [], shape: { type: 'free' }, output: { width: 200, height: 200, format: 'image/png' } })
                    await new Promise((resolve, reject) => {
                        cropper.once('ready', resolve); cropper.once('error', ({ error }) => reject(error))
                    })
                    cropper.setTransform({ x: 0, y: 0, scale: 2 })
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
                    const image = cropper.element.querySelector('img')
                    const rect = image.getBoundingClientRect()
                    const external = externalImage.getBoundingClientRect()
                    window.previewSizeFixture = { cropper, host, outside, style }
                    return { width: rect.width, height: rect.height, external: [external.width, external.height],
                        transform: cropper.getTransform() }
                }, { entry, width, height, hostStyle })
                try {
                    const fit = Math.min(200 / width, 200 / height) * 2
                    const label = JSON.stringify({ width, height, hostStyle })
                    const screenshot = await page.getByRole('group', { name: 'Image crop area' }).screenshot()
                    const samples = await page.evaluate(async ({ screenshot, samplePoints }) => {
                        const crop = await window.previewSizeFixture.cropper.crop()
                        const blobs = [crop, new Blob([Uint8Array.from(atob(screenshot), value => value.charCodeAt(0))], { type: 'image/png' })]
                        return Promise.all(blobs.map(async blob => {
                            const bitmap = await createImageBitmap(blob)
                            const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height
                            const ctx = canvas.getContext('2d'); ctx.drawImage(bitmap, 0, 0); bitmap.close()
                            return { width: canvas.width, height: canvas.height,
                                pixels: samplePoints.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]) }
                        }))
                    }, { screenshot: screenshot.toString('base64'), samplePoints })
                    const pixels = samplePoints.map(([, y]) => colors[Math.floor(((y + .5) / fit) / (height / 4))])
                    assert.deepEqual(samples[0], { width: 200, height: 200, pixels }, label + ' exported crop')
                    assert.deepEqual(samples[1], samples[0], label + ' visible preview pixels')
                    assert.deepEqual([geometry.width, geometry.height], [width * fit, height * fit], label + ' preview geometry')
                    assert.deepEqual(geometry.transform, { x: 0, y: 0, scale: 2, rotation: 0 })
                    assert.deepEqual(geometry.external, hostStyle === 'none' ? [200, 200] : [100, 80], 'generic host style remains on other images')
                } finally {
                    await page.evaluate(() => {
                        const { cropper, host, outside, style } = window.previewSizeFixture
                        cropper.destroy(); host.remove(); outside.remove(); style.remove()
                    })
                }
            }
        }
    })
}

for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`transform equality accepts separately evaluated owner-realm values (${entry})`, async page => {
        const result = await page.evaluate(async entry => {
            const { TransformState } = await import(entry)
            const frame = document.createElement('iframe')
            const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }))
            frame.srcdoc = '<script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>'
            document.body.append(frame)
            try {
                await loaded
                const { TransformState: FrameState } = await frame.contentWindow.eval(`import(${JSON.stringify(entry)})`)
                const other = entry === '/src/index.js' ? '/dist/src/index.js' : '/src/index.js'
                const { TransformState: OtherState } = await import(other)
                const coords = [17, -25, 1.25, -90]
                const own = new TransformState(...coords)
                const peers = [new FrameState(...coords), new OtherState(...coords)]
                const compare = (a, b) => [a.equals(b), b.equals(a)]
                const different = [[18, -25, 1.25, -90], [17, -24, 1.25, -90], [17, -25, 2, -90], [17, -25, 1.25, 0]]
                return {
                    independent: [TransformState !== FrameState, TransformState !== OtherState],
                    equal: peers.map(peer => compare(own, peer)),
                    different: [FrameState, OtherState].map(State => different.map(values => compare(own, new State(...values)))),
                    original: own.toPlain(),
                }
            } finally { frame.remove() }
        }, entry)
        const unequal = Array.from({ length: 4 }, () => [false, false])
        assert.deepEqual(result, {
            independent: [true, true], equal: [[true, true], [true, true]],
            different: [unequal, unequal], original: { x: 17, y: -25, scale: 1.25, rotation: -90 },
        })
    })
}

for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`pre-fit transforms reject and fitted attachment stays usable (${entry})`, async page => {
        const results = await page.evaluate(async entry => {
            const { Cropper } = await import(entry)
            const results = []
            for (const mode of ['ready', 'attach', 'failed']) {
                const source = new Image()
                const host = document.body.appendChild(document.createElement('main'))
                const changes = [], failure = new Error('ordinary attach failure')
                let cropper, attachedBeforeReady = false, reads = 0
                const customInteractions = mode === 'ready' ? [] : [{
                    enabled: true,
                    attach(ctx) {
                        attachedBeforeReady = !cropper.ready
                        ctx.setTransform({ ...ctx.getTransform(), x: 30, scale: 2 })
                        if (mode === 'failed') throw failure
                    },
                    detach() {},
                }]
                cropper = new Cropper({
                    source, container: host, viewportSize: 200, interactions: [], customInteractions,
                    initialTransform: { x: 10, scale: 1.5 }, shape: { type: 'free' },
                    output: { width: 32, format: 'image/png' },
                })
                const exception = callback => {
                    try { callback(); return null }
                    catch (error) { return error.message }
                }
                try {
                    cropper.on('change', ({ transform }) => changes.push(transform))
                    const settled = new Promise(resolve => {
                        cropper.once('ready', () => resolve('ready'))
                        cropper.once('error', ({ error }) => resolve(error))
                    })
                    const rejected = [
                        exception(() => cropper.setTransform({ x: 30, scale: 2 })),
                        exception(() => cropper.setTransform({ get x() { reads++; return 99 } })),
                    ]
                    const harmlessReset = exception(() => cropper.reset())
                    const before = cropper.getTransform(), beforeChanges = changes.slice()
                    const canvas = document.createElement('canvas')
                    canvas.width = 400; canvas.height = 200
                    source.src = canvas.toDataURL()
                    const settlement = await settled
                    const after = cropper.getTransform(), afterChanges = changes.slice()
                    const laterEdit = exception(() => cropper.setTransform({ y: 71 }))
                    const reset = exception(() => cropper.reset())
                    results.push({
                        mode, rejected, harmlessReset, reads, before, beforeChanges, after, afterChanges,
                        attachedBeforeReady, settlement: settlement === failure ? 'failure' : settlement,
                        laterEdit, reset, final: cropper.getTransform(), finalChanges: changes.slice(),
                        ready: cropper.ready, mounted: !!cropper.element?.isConnected,
                    })
                } finally { cropper.destroy(); host.remove() }
            }
            return results
        }, entry)
        const provisional = { x: 0, y: 0, scale: 1, rotation: 0 }
        const fitted = { x: 10, y: 50, scale: 1.5, rotation: 0 }
        const edited = { x: 30, y: 50, scale: 2, rotation: 0 }
        for (const result of results) {
            assert.deepEqual(result.rejected, Array(2).fill('Image geometry not initialized'))
            assert.equal(result.harmlessReset, null)
            assert.equal(result.reads, 0)
            assert.deepEqual(result.before, provisional)
            assert.deepEqual(result.beforeChanges, [])
            assert.equal(result.attachedBeforeReady, result.mode !== 'ready')
            assert.deepEqual(result.after, result.mode === 'ready' ? fitted : edited)
            assert.deepEqual(result.afterChanges, result.mode === 'ready' ? [] : [edited])
            if (result.mode === 'failed') {
                assert.equal(result.settlement, 'failure')
                assert.equal(result.laterEdit, 'Image geometry not initialized')
                assert.equal(result.reset, 'Image geometry not initialized')
                assert.deepEqual(result.final, edited)
                assert.deepEqual(result.finalChanges, [edited])
                assert.equal(result.ready, false)
                assert.equal(result.mounted, false)
            } else {
                assert.equal(result.settlement, 'ready')
                assert.equal(result.laterEdit, null)
                assert.equal(result.reset, null)
                assert.deepEqual(result.final, fitted)
                assert.deepEqual(result.finalChanges, result.mode === 'ready'
                    ? [{ ...fitted, y: 71 }, fitted]
                    : [edited, { ...edited, y: 71 }, fitted])
                assert.equal(result.ready, true)
                assert.equal(result.mounted, true)
            }
        }
    })
}


for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`custom scroll regions retain native keyboard arrows on their axis (${entry})`, async page => {
        for (const [axis, direction, shadow] of [['vertical', 'ltr', false], ['vertical', 'rtl', true], ['horizontal', 'ltr', true], ['horizontal', 'rtl', false]]) {
            await page.evaluate(async ({ entry, axis, direction, shadow }) => {
                const { Cropper, FreeShape } = await import(entry)
                const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 200
                const host = document.body.appendChild(document.createElement('div'))
                const shape = new FreeShape(), events = []
                let scrollRegion, button, hidden, empty
                function createRegion(doc, overflow) {
                    const region = doc.createElement('div')
                    region.tabIndex = 0; region.dir = direction
                    region.style.cssText = `width:100px;height:60px;overflow-x:${axis === 'horizontal' ? overflow === 'none' ? 'auto' : overflow : 'hidden'};overflow-y:${axis === 'vertical' ? overflow === 'none' ? 'auto' : overflow : 'hidden'};scroll-behavior:auto`
                    const content = doc.createElement('div')
                    content.style.cssText = `width:${axis === 'horizontal' && overflow !== 'none' ? 1000 : 80}px;height:${axis === 'vertical' && overflow !== 'none' ? 800 : 40}px`
                    region.append(content)
                    return region
                }
                const strategy = {
                    renderMask(size, doc) {
                        const mask = shape.renderMask(size, doc)
                        mask.style.pointerEvents = 'auto'
                        const wrapper = mask.appendChild(doc.createElement('div'))
                        const root = shadow ? wrapper.attachShadow({ mode: 'open' }) : wrapper
                        scrollRegion = createRegion(doc, 'auto'); root.append(scrollRegion)
                        button = doc.createElement('button'); button.textContent = 'Nested control'; scrollRegion.firstChild.append(button)
                        hidden = createRegion(doc, 'hidden'); root.append(hidden)
                        empty = createRegion(doc, 'none'); empty.style.overflow = 'auto'; root.append(empty)
                        wrapper.addEventListener('keydown', event => { events.push(event.isTrusted) })
                        return mask
                    },
                    getClipRegion(size) { return shape.getClipRegion(size) },
                    update(size) { shape.update(size) }, destroy() { shape.destroy() },
                }
                const cropper = new Cropper({ source: canvas.toDataURL(), container: host, viewportSize: 240,
                    interactions: ['keyboard'], limits: { allowRotation: true }, shapeStrategy: strategy })
                await new Promise((resolve, reject) => { cropper.once('ready', resolve); cropper.once('error', ({ error }) => reject(error)) })
                const changes = []; cropper.on('change', ({ transform }) => changes.push(transform))
                window.keyboardScrollFixture = { cropper, host, scrollRegion, button, hidden, empty, changes, events }
                scrollRegion.focus()
            }, { entry, axis, direction, shadow })
            const label = JSON.stringify({ entry, axis, direction, shadow })
            try {
                const read = () => page.evaluate(() => {
                    const { cropper, scrollRegion, changes, events } = window.keyboardScrollFixture
                    return { state: cropper.getTransform(), x: scrollRegion.scrollLeft, y: scrollRegion.scrollTop,
                        changes: changes.length, allTrusted: events.every(Boolean) }
                })
                const key = axis === 'vertical' ? 'ArrowDown' : direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
                const reverse = axis === 'vertical' ? 'ArrowUp' : direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft'
                const orthogonal = axis === 'vertical' ? 'ArrowRight' : 'ArrowDown'
                const before = await read()
                await page.keyboard.press(key)
                assert.deepEqual((await read()).state, before.state, label + ': scroll region must not pan the crop')
                await page.waitForFunction(axis => Math.abs(window.keyboardScrollFixture.scrollRegion[axis === 'vertical' ? 'scrollTop' : 'scrollLeft']) > 0, axis)
                const scroll = await read()
                assert.ok(axis === 'vertical' ? scroll.y > 0 : direction === 'rtl' ? scroll.x < 0 : scroll.x > 0, label)
                await page.evaluate(({ axis, direction }) => {
                    const { scrollRegion, button } = window.keyboardScrollFixture
                    button.focus({ preventScroll: true })
                    if (axis === 'vertical') scrollRegion.scrollTop = scrollRegion.scrollHeight
                    else scrollRegion.scrollLeft = (direction === 'rtl' ? -1 : 1) * scrollRegion.scrollWidth
                }, { axis, direction })
                await page.keyboard.press(key)
                assert.deepEqual((await read()).state, before.state, label + ': nested focused control at boundary')
                await page.keyboard.press(reverse)
                assert.deepEqual((await read()).state, before.state, label + ': native reverse scroll')
                assert.equal((await read()).changes, 0, label)
                await page.evaluate(() => window.keyboardScrollFixture.scrollRegion.focus({ preventScroll: true }))
                await page.keyboard.press(orthogonal)
                assert.equal((await read()).changes, 1, label + ': orthogonal arrow remains a crop edit')
                for (const name of ['hidden', 'empty']) {
                    await page.evaluate(name => window.keyboardScrollFixture[name].focus({ preventScroll: true }), name)
                    await page.keyboard.press(key)
                }
                assert.equal((await read()).changes, 3, label + ': hidden/nonoverflow panels do not own keyboard scroll')
                await page.evaluate(() => window.keyboardScrollFixture.scrollRegion.focus({ preventScroll: true }))
                await page.keyboard.press('r')
                await page.keyboard.press('=')
                assert.equal((await read()).state.rotation, 15, label)
                assert.ok((await read()).state.scale > 1, label)
                assert.equal((await read()).changes, 5, label)
                await page.evaluate(() => window.keyboardScrollFixture.cropper.element.focus({ preventScroll: true }))
                await page.keyboard.press('ArrowDown')
                assert.equal((await read()).changes, 6, label + ': viewport arrow remains usable')
                assert.equal((await read()).allTrusted, true, label)
            } finally {
                await page.evaluate(() => {
                    window.keyboardScrollFixture.cropper.destroy()
                    window.keyboardScrollFixture.host.remove()
                    delete window.keyboardScrollFixture
                })
            }
        }
    })
}


for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`positive open-shadow host retains native internal Tab order inside modal (${entry})`, async page => {
        for (const delegatesFocus of [false, true]) {
            await page.evaluate(async ({ entry, delegatesFocus }) => {
                const { CropperDialog, FreeShape } = await import(entry)
                const wrapper = document.body.appendChild(document.createElement('main'))
                const opener = wrapper.appendChild(document.createElement('button')); opener.id = 'scope-opener'
                const outside = wrapper.appendChild(document.createElement('button')); outside.tabIndex = 2; outside.id = 'scope-outside'; opener.focus()
                function makeMask(doc) {
                    const mask = doc.createElement('div')
                    mask.style.cssText = 'position:absolute;inset:0;pointer-events:auto'
                    const prior = mask.appendChild(doc.createElement('button')); prior.tabIndex = 1; prior.id = 'scope-prior'
                    const host = mask.appendChild(doc.createElement('section')); host.tabIndex = 1; host.id = 'scope-host'
                    const shadow = host.attachShadow({ mode: 'open', delegatesFocus })
                    const add = (name, tag, tabIndex) => { const node = shadow.appendChild(doc.createElement(tag)); node.id = name; if (tabIndex !== undefined) node.tabIndex = tabIndex; return node }
                    add('inner-p2', 'input', 2); add('inner-p1', 'input', 1)
                    add('inner-edit', 'textarea')
                    const firstRadio = add('inner-radio-1', 'input'); firstRadio.type = 'radio'; firstRadio.name = 'inner-group'
                    const selectedRadio = add('inner-radio-2', 'input'); selectedRadio.type = 'radio'; selectedRadio.name = 'inner-group'; selectedRadio.checked = true
                    const disabled = add('inner-disabled', 'button'); disabled.disabled = true
                    const innerHost = add('inner-host', 'div', 0)
                    const nested = innerHost.attachShadow({ mode: 'open' }); const nestedButton = nested.appendChild(doc.createElement('button')); nestedButton.id = 'nested-button'; nestedButton.textContent = 'Nested'
                    const editable = add('inner-editable', 'div'); editable.contentEditable = 'true'; editable.textContent = 'Editable'
                    shadow.append(doc.createElement('slot'))
                    const slotted = host.appendChild(doc.createElement('button')); slotted.id = 'slotted-control'; slotted.tabIndex = 2; slotted.textContent = 'Slotted'
                    const last = mask.appendChild(doc.createElement('button')); last.tabIndex = 3; last.id = 'scope-next'
                    return { mask, host, prior, last, shadow }
                }
                const standalone = makeMask(document); wrapper.append(standalone.mask); standalone.prior.focus()
                const read = () => { let active = document.activeElement; while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement; return active?.id || active?.getAttribute('aria-label') || active?.textContent?.trim() || null }
                window.positiveScope = { wrapper, opener, outside, standalone, makeMask, read, CropperDialog, FreeShape }
            }, { entry, delegatesFocus })
            const label = JSON.stringify({ entry, delegatesFocus })
            const read = () => page.evaluate(() => window.positiveScope.read())
            const next = async (key, name) => { await page.keyboard.press(key); assert.equal(await read(), name, label + ' ' + key) }
            try {
                const scopeOrder = []
                for (let i = 0; i < 12; i++) {
                    await page.keyboard.press('Tab'); const active = await read()
                    if (active === 'scope-outside') break
                    scopeOrder.push(active)
                }
                assert.deepEqual(scopeOrder, [ ...(delegatesFocus ? [] : ['scope-host']), 'inner-p1', 'inner-p2', 'inner-edit', 'inner-radio-2', 'inner-host', 'nested-button', 'inner-editable', 'slotted-control' ], label + ': standalone native order')
                assert.equal(await read(), 'scope-outside', label)
                for (const name of scopeOrder.slice().reverse()) await next('Shift+Tab', name)
                await next('Shift+Tab', 'scope-prior')
                await page.evaluate(async () => {
                    const f = window.positiveScope; f.standalone.mask.remove(); f.opener.focus()
                    const source = document.createElement('canvas'); source.width = source.height = 100
                    const shape = new f.FreeShape()
                    const strategy = { renderMask(size, owner) { f.modal = f.makeMask(owner); return f.modal.mask },
                        getClipRegion(size) { return shape.getClipRegion(size) }, update() {}, destroy() { f.modal.mask.remove() } }
                    f.dialog = new f.CropperDialog(source.toDataURL(), { toolbar: false, viewportSize: 240, shapeStrategy: strategy }).open()
                })
                await page.waitForFunction(() => !window.positiveScope.dialog.element.querySelector('.oe-cropper-btn--confirm').disabled)
                const full = ['scope-prior', ...scopeOrder, 'scope-next', 'Image crop area', 'Cancel', 'Apply']
                for (const name of full) await next('Tab', name)
                await next('Tab', full[0])
                for (const name of full.slice().reverse()) await next('Shift+Tab', name)
                await page.evaluate(() => {
                    const input = window.positiveScope.modal.shadow.querySelector('#inner-p1')
                    input.focus(); input.addEventListener('keydown', event => { if (event.key === 'Tab') event.preventDefault() }, { once: true })
                })
                await next('Tab', 'inner-p1'); await next('Tab', 'inner-p2')
                await page.keyboard.press('Escape')
                assert.deepEqual(await page.evaluate(async () => ({ result: await window.positiveScope.dialog.result,
                    active: window.positiveScope.read() })), { result: null, active: 'scope-opener' }, label)
            } finally { await page.evaluate(() => { window.positiveScope.dialog?.destroy(); window.positiveScope.wrapper.remove(); delete window.positiveScope }) }
        }
    })
}


for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`implicit native scroll stops retain the standalone order in positive open shadow scope (${entry})`, async page => {
        for (const delegatesFocus of [false, true]) for (const profile of ['implicit', 'explicit', 'negative', 'empty', 'child', 'child-negative', 'hidden', 'interior', 'only']) {
            await page.evaluate(async ({ entry, delegatesFocus, profile }) => {
                const { CropperDialog, FreeShape } = await import(entry)
                const wrapper = document.body.appendChild(document.createElement('main'))
                const opener = wrapper.appendChild(document.createElement('button')); opener.id = 'scroll-opener'
                const outside = wrapper.appendChild(document.createElement('button')); outside.tabIndex = 2; outside.id = 'scroll-outside'; opener.focus()
                function makeMask(doc) {
                    const mask = doc.createElement('div'); mask.style.cssText = 'position:absolute;inset:0;pointer-events:auto'
                    const prior = mask.appendChild(doc.createElement('button')); prior.tabIndex = 1; prior.id = 'scroll-prior'
                    const host = mask.appendChild(doc.createElement('div')); host.tabIndex = 1; host.id = 'scroll-host'
                    const shadow = host.attachShadow({ mode: 'open', delegatesFocus })
                    const add = (parent, tag, id) => { const element = parent.appendChild(doc.createElement(tag)); element.id = id; return element }
                    if (profile !== 'only') add(shadow, 'button', 'scroll-button')
                    const scroller = add(shadow, 'div', 'implicit-scroll')
                    scroller.style.cssText = `width:150px;height:60px;overflow:${profile === 'hidden' ? 'hidden' : 'auto'};background:white`
                    if (profile === 'explicit') scroller.tabIndex = 0
                    if (profile === 'negative') scroller.tabIndex = -1
                    const contents = add(scroller, 'div', 'scroll-contents'); contents.style.height = profile === 'empty' ? '30px' : '500px'
                    if (profile === 'child' || profile === 'child-negative') {
                        const child = add(contents, 'button', 'scroll-child'); if (profile === 'child-negative') child.tabIndex = -1
                    } else contents.textContent = 'Native scrolling text'
                    if (profile === 'interior') add(shadow, 'button', 'scroll-after')
                    const last = mask.appendChild(doc.createElement('button')); last.tabIndex = 3; last.id = 'scroll-next'
                    return { mask, host, prior, last, scroller }
                }
                const standalone = makeMask(document); wrapper.append(standalone.mask); standalone.prior.focus()
                const read = () => { let active = document.activeElement; while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement; return active?.id || active?.getAttribute('aria-label') || active?.textContent?.trim() || null }
                window.implicitScope = { wrapper, opener, outside, standalone, makeMask, read, CropperDialog, FreeShape }
            }, { entry, delegatesFocus, profile })
            const label = JSON.stringify({ entry, delegatesFocus, profile })
            const read = () => page.evaluate(() => window.implicitScope.read())
            const next = async (key, name) => { await page.keyboard.press(key); assert.equal(await read(), name, label + ' ' + key) }
            try {
                const native = []
                for (let i = 0; i < 8; i++) {
                    await page.keyboard.press('Tab'); const active = await read()
                    if (active === 'scroll-outside') break
                    native.push(active)
                }
                assert.equal(await read(), 'scroll-outside', label + ': native positive scope boundary')
                const implicitSupported = native.includes('implicit-scroll')
                if (['implicit', 'child-negative', 'interior', 'only'].includes(profile)) {
                    // Browser native implicit focus policies vary. The modal must
                    // match the actual standalone sequence, not invent tabindex.
                    assert.equal(await page.evaluate(() => window.implicitScope.standalone.scroller.hasAttribute('tabindex')), false, label)
                } else assert.equal(implicitSupported, profile === 'explicit', label + ': explicit/nonoverflow/child controls')
                for (const name of native.slice().reverse()) await next('Shift+Tab', name)
                await next('Shift+Tab', 'scroll-prior')
                await page.evaluate(async () => {
                    const f = window.implicitScope; f.standalone.mask.remove(); f.opener.focus()
                    const source = document.createElement('canvas'); source.width = source.height = 100; const shape = new f.FreeShape()
                    const strategy = { renderMask(size, owner) { f.modal = f.makeMask(owner); return f.modal.mask },
                        getClipRegion(size) { return shape.getClipRegion(size) }, update() {}, destroy() { f.modal.mask.remove() } }
                    f.dialog = new f.CropperDialog(source.toDataURL(), { toolbar: false, viewportSize: 240, shapeStrategy: strategy }).open()
                })
                await page.waitForFunction(() => !window.implicitScope.dialog.element.querySelector('.oe-cropper-btn--confirm').disabled)
                const full = ['scroll-prior', ...native, 'scroll-next', 'Image crop area', 'Cancel', 'Apply']
                for (const name of full) await next('Tab', name)
                await next('Tab', full[0]); for (const name of full.slice().reverse()) await next('Shift+Tab', name)
                assert.equal(await page.evaluate(() => window.implicitScope.modal.scroller.getAttribute('tabindex')), profile === 'explicit' ? '0' : profile === 'negative' ? '-1' : null, label + ': no author tabindex changes')
                await page.keyboard.press('Escape')
                assert.deepEqual(await page.evaluate(async () => ({ result: await window.implicitScope.dialog.result,
                    active: window.implicitScope.read() })), { result: null, active: 'scroll-opener' }, label)
            } finally { await page.evaluate(() => { window.implicitScope.dialog?.destroy(); window.implicitScope.wrapper.remove(); delete window.implicitScope }) }
        }
    })
}


for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser(`pinch uses viewport-owned slotted contacts and excludes outside contacts (${entry})`, async page => {
        await page.setViewportSize({ width: 700, height: 500 })
        const session = await page.context().newCDPSession(page)
        try {
            for (const mode of ['open', 'closed']) {
                for (const scenario of ['assigned', 'mixed', 'third-outside', 'unrelated', 'consumed', 'drag-handoff']) {
                    const point = await page.evaluate(async ({ entry, mode, scenario }) => {
                        const { Cropper, FreeShape } = await import(entry)
                        document.querySelector('#result').style.display = 'none'
                        const css = await fetch('/styles/cropper.css').then(response => response.text())
                        const wrapper = document.body.appendChild(document.createElement('div'))
                        wrapper.style.cssText = 'position:relative;width:640px;height:440px;margin:10px'
                        const root = wrapper.attachShadow({ mode })
                        const style = root.appendChild(document.createElement('style'))
                        style.textContent = css
                        const host = root.appendChild(document.createElement('main'))
                        host.style.cssText = 'width:200px;height:200px'
                        const outsideSlot = root.appendChild(document.createElement('slot'))
                        outsideSlot.name = 'outside'
                        outsideSlot.style.cssText = 'position:absolute;left:260px;top:0;width:120px;height:200px;display:block;touch-action:none'
                        const outside = wrapper.appendChild(document.createElement('div'))
                        outside.slot = 'outside'; outside.style.cssText = 'width:100%;height:100%;background:#ddd;touch-action:none'
                        const assigned = wrapper.appendChild(document.createElement('div'))
                        assigned.slot = 'surface'; assigned.style.cssText = 'width:100%;height:100%;background:#ddd;touch-action:none'
                        let consume = false
                        assigned.addEventListener('touchmove', event => { if (consume) event.preventDefault() }, { passive: false })
                        const shape = new FreeShape()
                        const strategy = {
                            renderMask(_size, doc) {
                                const mask = doc.createElement('div')
                                mask.style.cssText = 'position:absolute;inset:0;pointer-events:auto;display:flex'
                                const slot = mask.appendChild(doc.createElement('slot')); slot.name = 'surface'
                                slot.style.cssText = 'display:block;width:50%;height:100%'
                                const light = mask.appendChild(doc.createElement('div'))
                                light.style.cssText = 'width:50%;height:100%;background:#eee'
                                return mask
                            },
                            getClipRegion(size) { return shape.getClipRegion(size) }, update() {}, destroy() {},
                        }
                        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 200
                        const cropper = new Cropper({ source: canvas.toDataURL(), container: host, viewportSize: 200,
                            shapeStrategy: strategy, interactions: scenario === 'drag-handoff' ? ['drag', 'pinch'] : ['pinch'] })
                        await new Promise((resolve, reject) => {
                            cropper.once('ready', resolve); cropper.once('error', ({ error }) => reject(error))
                        })
                        const events = []
                        cropper.element.addEventListener('touchmove', event => {
                            events.push({ trusted: event.isTrusted, prevented: event.defaultPrevented,
                                assigned: [...event.touches].some(touch => touch.target === assigned && !cropper.element.contains(touch.target)),
                                outside: [...event.touches].some(touch => touch.target === outside) })
                        })
                        window.pinchSlotFixture = { cropper, wrapper, events, setConsume(value) { consume = value } }
                        const rect = cropper.element.getBoundingClientRect()
                        return { x: rect.x, y: rect.y }
                    }, { entry, mode, scenario })
                    const touch = (type, positions) => session.send('Input.dispatchTouchEvent', {
                        type, touchPoints: positions.map(([x, y], i) => ({ x: point.x + x, y: point.y + y, id: i + 1 })),
                    })
                    const read = () => page.evaluate(() => ({ transform: pinchSlotFixture.cropper.getTransform(), events: pinchSlotFixture.events }))
                    const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${mode} ${scenario}: ${actual} vs ${expected}`)
                    try {
                        const assignedPair = ['assigned', 'consumed'].includes(scenario)
                        const start = assignedPair ? [[25, 100], [75, 100]]
                            : scenario === 'unrelated' ? [[50, 100], [300, 100]] : [[50, 100], [150, 100]]
                        await touch('touchStart', start)
                        if (scenario === 'third-outside') await touch('touchStart', [...start, [300, 100]])
                        if (scenario === 'consumed') {
                            await page.evaluate(() => pinchSlotFixture.setConsume(true))
                            await touch('touchMove', [[15, 100], [85, 100]])
                            assert.deepEqual((await read()).transform, { x: 0, y: 0, scale: 1, rotation: 0 })
                            await page.evaluate(() => pinchSlotFixture.setConsume(false))
                        }
                        const moved = scenario === 'assigned' ? [[15, 100], [85, 100]]
                            : scenario === 'consumed' ? [[20, 100], [80, 100]]
                                : scenario === 'unrelated' ? [[40, 100], [320, 100]] : [[40, 100], [160, 100]]
                        await touch('touchMove', scenario === 'third-outside' ? [...moved, [320, 100]] : moved)
                        await touch('touchEnd', [])
                        const { transform, events } = await read()
                        const scale = scenario === 'unrelated' ? 1 : scenario === 'assigned' ? 1.4 : 1.2
                        closeTo(transform.scale, scale)
                        closeTo(transform.x, (assignedPair ? 50 : 100) * (1 - scale))
                        closeTo(transform.y, 100 * (1 - scale))
                        assert.ok(events.some(event => event.trusted && event.assigned && event.prevented === (scenario !== 'unrelated')))
                        if (['third-outside', 'unrelated'].includes(scenario)) assert.ok(events.some(event => event.outside))
                    } finally {
                        await page.evaluate(() => { pinchSlotFixture.cropper.destroy(); pinchSlotFixture.wrapper.remove() })
                    }
                }
            }
        } finally { await session.detach() }
    }, { hasTouch: true })
}


for (const scope of ['main', 'open', 'closed']) {
    testInBrowser(`dialog accessible names belong to their own title IDs (${scope})`, async page => {
        await page.setViewportSize({ width: 900, height: 650 })
        const cdp = await page.context().newCDPSession(page)
        try {
            for (const profile of ['host-source', 'host-dist', 'blank', 'custom', 'independent-forced', 'detached', 'unchanged']) {
                await page.reload()
                const result = await page.evaluate(async ({ scope, profile }) => {
                    const [source, distribution, css] = await Promise.all([
                        import('/src/index.js'), import('/dist/src/index.js'), fetch('/styles/cropper.css').then(response => response.text()),
                    ])
                    document.querySelector('#result').style.display = 'none'
                    const wrapper = document.body.appendChild(document.createElement('main'))
                    const tree = scope === 'main' ? wrapper : wrapper.attachShadow({ mode: scope })
                    const style = tree.appendChild(document.createElement('style')); style.textContent = css
                    const lookup = id => tree.getElementById?.(id) ?? document.getElementById(id)
                    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 100
                    const independent = ['independent-forced', 'detached'].includes(profile)
                    const hosts = independent ? [document.createElement('div'), document.createElement('div')] : [document.createElement('div')]
                    if (profile !== 'detached') tree.append(...hosts)
                    const originalRandom = crypto.getRandomValues
                    let entropyCalls = 0
                    if (profile === 'independent-forced') crypto.getRandomValues = array => { entropyCalls++; return array.fill(12345) }
                    const dialogs = [], before = [], authors = [], expected = []
                    try {
                        for (const [index, pkg] of (independent ? [source, distribution] : [profile === 'host-dist' || profile === 'custom' ? distribution : source]).entries()) {
                            const name = `Own title ${index}`
                            const dialog = new pkg.CropperDialog(canvas.toDataURL(), { title: profile === 'blank' ? '' : name, locale: { title: 'Localized title' }, toolbar: false })
                            dialogs.push(dialog)
                            const panel = dialog.element.querySelector('[role=dialog]'), title = panel.querySelector('.oe-cropper-title')
                            before.push({ id: panel.id, title: title?.id ?? null })
                            if (['host-source', 'host-dist', 'blank', 'custom'].includes(profile)) {
                                const author = hosts[index].appendChild(document.createElement('span')); author.id = panel.id; author.textContent = 'Host element'
                                authors.push([author, author.id])
                                if (title) {
                                    const heading = hosts[index].appendChild(document.createElement('h2')); heading.id = title.id; heading.textContent = 'External heading'
                                    authors.push([heading, heading.id])
                                }
                            }
                            if (profile === 'custom') {
                                const heading = hosts[index].appendChild(document.createElement('h2'))
                                heading.id = 'custom-external-name'; heading.textContent = 'Extra heading'
                                panel.setAttribute('aria-labelledby', title.id + ' ' + heading.id)
                                panel.setAttribute('aria-label', 'Explicit alternative')
                            }
                            expected.push(profile === 'blank' ? 'Localized title' : profile === 'custom' ? name + ' Extra heading' : name)
                            dialog.open(hosts[index])
                        }
                    } finally { if (profile === 'independent-forced') crypto.getRandomValues = originalRandom }
                    const idsBeforeMount = dialogs.map(dialog => dialog.element.querySelector('[role=dialog]').id)
                    if (profile === 'detached') tree.append(...hosts)
                    const read = () => dialogs.map((dialog, index) => {
                        const panel = dialog.element.querySelector('[role=dialog]'), title = panel.querySelector('.oe-cropper-title')
                        const refs = panel.getAttribute('aria-labelledby')?.split(/\s+/) ?? []
                        const owned = title ? lookup(title.id) === title && refs.includes(title.id) : refs.length === 0
                        return { id: panel.id, title: title?.id ?? null, owned, localPanel: lookup(panel.id) === panel,
                            label: panel.getAttribute('aria-label'), refs, connected: panel.isConnected, state: dialog.state }
                    })
                    window.dialogIdFixture = { dialogs, hosts, wrapper, read, authors, lookup }
                    return { before, idsBeforeMount, results: read(), expected, entropyCalls }
                }, { scope, profile })
                try {
                    const allIds = result.results.flatMap(({ id, title }) => title ? [id, title] : [id])
                    assert.equal(new Set(allIds).size, allIds.length, profile)
                    assert.ok(result.results.every(dialog => dialog.owned && dialog.localPanel && dialog.connected && dialog.state === 'open'), profile)
                    if (profile === 'unchanged') assert.deepEqual({ id: result.results[0].id, title: result.results[0].title }, result.before[0])
                    if (profile === 'independent-forced') assert.equal(result.entropyCalls, 2)
                    if (profile === 'detached') assert.equal(new Set(result.idsBeforeMount).size, 2)
                    if (profile === 'blank') assert.equal(result.results[0].label, 'Localized title')
                    if (profile === 'custom') {
                        assert.equal(result.results[0].label, 'Explicit alternative')
                        assert.ok(result.results[0].refs.includes('custom-external-name'))
                    }
                    const authorsRetained = await page.evaluate(() => dialogIdFixture.authors.every(([author, id]) => author.id === id && dialogIdFixture.lookup(id) === author))
                    assert.equal(authorsRetained, true, profile)
                    const { frameTree } = await cdp.send('Page.getFrameTree')
                    const nodes = (await cdp.send('Accessibility.getFullAXTree', { frameId: frameTree.frame.id })).nodes
                    const names = nodes.filter(node => node.role?.value === 'dialog' && !node.ignored).map(node => node.name?.value)
                    assert.deepEqual(names.sort(), result.expected.slice().sort(), scope + ' ' + profile)
                    const repeated = await page.evaluate(() => {
                        const f = dialogIdFixture
                        f.dialogs.forEach((dialog, index) => dialog.open(f.hosts[index]))
                        return f.read().map(({ id, title }) => ({ id, title }))
                    })
                    assert.deepEqual(repeated, result.results.map(({ id, title }) => ({ id, title })))
                } finally {
                    await page.evaluate(() => {
                        dialogIdFixture.dialogs.reverse().forEach(dialog => dialog.destroy())
                        dialogIdFixture.wrapper.remove()
                    })
                }
            }
        } finally { await cdp.detach() }
    })
}


for (const scope of ['main', 'open', 'closed', 'iframe']) {
    for (const reverse of [false, true]) {
        testInBrowser(`independent dialog copies share topmost modal ownership (${scope}, reverse=${reverse})`, async page => {
            await page.setViewportSize({ width: 900, height: 650 })
            for (const scenario of ['normal', 'lower-close', 'retiring-successor', 'cancel-open']) {
                await page.evaluate(async ({ scope, reverse, scenario }) => {
                    const [source, distribution, css] = await Promise.all([
                        import('/src/index.js'), import('/dist/src/index.js'), fetch('/styles/cropper.css').then(response => response.text()),
                    ])
                    document.querySelector('#result').style.display = 'none'
                    const frame = scope === 'iframe' ? document.body.appendChild(document.createElement('iframe')) : null
                    if (frame) frame.style.cssText = 'width:800px;height:610px;border:0'
                    const doc = frame?.contentDocument ?? document
                    const wrapper = doc.body.appendChild(doc.createElement('main'))
                    const tree = ['open', 'closed'].includes(scope) ? wrapper.attachShadow({ mode: scope }) : wrapper
                    const style = tree.appendChild(doc.createElement('style')); style.textContent = css
                    const host = tree.appendChild(doc.createElement('div')), opener = host.appendChild(doc.createElement('button'))
                    opener.textContent = 'Open cropper'; opener.focus()
                    const originalSymbols = Object.getOwnPropertySymbols(doc)
                    const add = doc.addEventListener, remove = doc.removeEventListener
                    const listeners = new Set()
                    let added = 0, removed = 0, peak = 0
                    doc.addEventListener = function (name, handler, ...options) {
                        if (name === 'keydown') { added++; listeners.add(handler); peak = Math.max(peak, listeners.size) }
                        return add.call(this, name, handler, ...options)
                    }
                    doc.removeEventListener = function (name, handler, ...options) {
                        if (name === 'keydown') { removed++; listeners.delete(handler) }
                        return remove.call(this, name, handler, ...options)
                    }
                    const [a, b] = reverse ? [distribution, source] : [source, distribution]
                    const canvas = doc.createElement('canvas'); canvas.width = canvas.height = 100
                    const image = canvas.toDataURL(), options = { ownerDocument: doc, toolbar: false, viewportSize: 130 }
                    let lower, upper
                    const makeUpper = () => new b.CropperDialog(image, { ...options, title: 'Upper' })
                    const shape = new a.FreeShape()
                    const customShape = {
                        renderMask(size, owner) { return shape.renderMask(size, owner) },
                        getClipRegion(size) { return shape.getClipRegion(size) },
                        update(size) { shape.update(size) },
                        destroy() {
                            shape.destroy()
                            if (scenario === 'retiring-successor' && !upper) upper = makeUpper().open(host)
                        },
                    }
                    lower = new a.CropperDialog(image, { ...options, title: 'Lower', shapeStrategy: customShape }).open(host)
                    window.mixedStackFixture = { doc, frame, tree, wrapper, host, opener, lower, get upper() { return upper },
                        readyLower: () => !lower.element.querySelector('.oe-cropper-btn--confirm').disabled,
                        invoke() {
                            const lowerControl = lower.element.querySelector('.oe-cropper-btn--cancel'); lowerControl.focus()
                            if (scenario === 'retiring-successor') { lower.cancel(); return }
                            upper = makeUpper()
                            if (scenario === 'cancel-open') {
                                const append = host.appendChild
                                host.appendChild = function (node) { upper.cancel(); return append.call(this, node) }
                                try { upper.open(host) } finally { host.appendChild = append }
                            } else upper.open(host)
                        },
                        read() {
                            const active = tree.getRootNode().activeElement
                            return { lower: lower.state, upper: upper?.state, active: active === opener ? 'opener'
                                : active === lower.element.querySelector('.oe-cropper-btn--cancel') ? 'lower-control'
                                    : lower.element.contains(active) ? 'lower' : upper?.element.contains(active) ? 'upper' : null,
                                listeners: listeners.size, peak, added, removed, symbolsRestored: originalSymbols.length === Object.getOwnPropertySymbols(doc).length
                                    && originalSymbols.every(symbol => Object.getOwnPropertySymbols(doc).includes(symbol)) }
                        },
                        cleanup() { upper?.destroy(); lower.destroy(); doc.addEventListener = add; doc.removeEventListener = remove; wrapper.remove(); frame?.remove() },
                    }
                }, { scope, reverse, scenario })
                try {
                    await page.waitForFunction(() => mixedStackFixture.readyLower())
                    await page.evaluate(() => mixedStackFixture.invoke())
                    const read = () => page.evaluate(() => mixedStackFixture.read())
                    if (scenario === 'retiring-successor') {
                        assert.equal((await read()).lower, 'closed')
                        assert.equal((await read()).upper, 'open')
                        assert.equal((await read()).active, 'upper')
                    } else if (scenario === 'cancel-open') {
                        assert.equal((await read()).upper, 'closed')
                        assert.equal((await read()).lower, 'open')
                        assert.equal((await read()).active, 'lower-control')
                    } else {
                        const before = await read()
                        assert.equal(before.active, 'upper')
                        assert.equal(before.listeners, 1)
                        if (scenario === 'lower-close') {
                            await page.evaluate(() => mixedStackFixture.lower.destroy())
                            assert.equal((await read()).active, 'upper')
                        } else {
                            await page.evaluate(() => {
                                const button = mixedStackFixture.upper.element.querySelector('.oe-cropper-btn--cancel')
                                button.focus(); button.addEventListener('keydown', event => { if (event.key === 'Escape') event.preventDefault() }, { once: true })
                            })
                            await page.keyboard.press('Escape')
                            assert.equal((await read()).upper, 'open')
                            await page.keyboard.press('Tab')
                            assert.equal((await read()).active, 'upper')
                            await page.keyboard.press('Shift+Tab')
                            assert.equal((await read()).active, 'upper')
                        }
                    }
                    await page.keyboard.press('Escape')
                    if (scenario === 'normal') {
                        const after = await read()
                        assert.equal(after.upper, 'closed')
                        assert.equal(after.lower, 'open')
                        assert.equal(after.active, 'lower-control')
                        assert.equal(after.listeners, 1)
                        await page.keyboard.press('Escape')
                    }
                    const end = await read()
                    assert.equal(end.upper, 'closed')
                    assert.equal(end.lower, scenario === 'lower-close' ? 'destroyed' : 'closed')
                    assert.equal(end.active, 'opener')
                    assert.equal(end.listeners, 0)
                    assert.equal(end.peak, 1)
                    assert.equal(end.added, end.removed)
                    assert.equal(end.symbolsRestored, true)
                } finally { await page.evaluate(() => mixedStackFixture.cleanup()) }
            }
        })
    }
}


for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser('renderer draws validated geometry from one captured read (' + entry + ')', async page => {
        const results = await page.evaluate(async entry => {
            const { Renderer, TransformState } = await import(entry)
            const source = document.createElement('canvas')
            source.width = 64
            source.height = 48
            const paint = source.getContext('2d')
            for (const [color, x, y] of [['#f00', 0, 0], ['#0f0', 32, 0], ['#00f', 0, 24], ['#ff0', 32, 24]]) {
                paint.fillStyle = color
                paint.fillRect(x, y, 32, 24)
            }
            const image = new Image()
            image.src = source.toDataURL()
            await image.decode()
            const expected = paint.getImageData(0, 0, 64, 48).data
            const region = { type: 'rect', cx: 32, cy: 24, rx: 32, ry: 24 }
            const transform = { x: 0, y: 0, scale: 1, rotation: 0 }
            const outputConfig = { width: 64, height: 48, format: 'image/png' }
            const outcomes = []
            for (const [owner, field, changed] of [
                ['transform', 'x', 8], ['transform', 'y', 6], ['transform', 'scale', 1.25], ['transform', 'rotation', 15],
                ['region', 'cx', 40], ['region', 'cy', 30], ['region', 'rx', 24], ['region', 'ry', 18], ['region', 'type', 'circle'],
                ['image', 'naturalWidth', 80], ['image', 'naturalHeight', 64],
            ]) {
                let reads = 0
                const record = owner === 'transform' ? transform : owner === 'region' ? region : image
                const initial = record[field]
                const get = () => ++reads === 1 ? initial : changed
                let state = new TransformState(), clip = region
                if (owner === 'transform') {
                    class State extends TransformState { get [field]() { return get() } }
                    state = new State()
                } else if (owner === 'region') {
                    clip = { ...region, get [field]() { return get() } }
                } else Object.defineProperty(image, field, { get, configurable: true })
                try {
                    const blob = await new Renderer().render({ image, transform: state, clipRegion: clip, fitScale: 1, outputConfig })
                    const bitmap = await createImageBitmap(blob)
                    const out = document.createElement('canvas')
                    out.width = bitmap.width
                    out.height = bitmap.height
                    const context = out.getContext('2d')
                    context.drawImage(bitmap, 0, 0)
                    bitmap.close()
                    const pixels = context.getImageData(0, 0, out.width, out.height).data
                    const differingChannels = pixels.reduce((count, value, index) => count + (value !== expected[index]), 0)
                    outcomes.push({ field, reads, differingChannels, dimensions: [out.width, out.height], type: blob.type })
                } finally {
                    if (owner === 'image') delete image[field]
                }
            }
            return outcomes
        }, entry)
        assert.deepEqual(results, [
            'x', 'y', 'scale', 'rotation', 'cx', 'cy', 'rx', 'ry', 'type', 'naturalWidth', 'naturalHeight',
        ].map(field => ({ field, reads: 1, differingChannels: 0, dimensions: [64, 48], type: 'image/png' })))
    })
}


for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser('standalone toolbar owns its captured native range (' + entry + ')', async page => {
        for (const mode of ['separate', 'shared', 'accessors']) {
            await page.evaluate(async ({ entry, mode }) => {
                const { Toolbar } = await import(entry)
                const original = { minScale: .5, maxScale: 2, allowRotation: false }
                const later = { minScale: 1.5, maxScale: 4, allowRotation: true }
                const reads = { minScale: 0, maxScale: 0, allowRotation: 0 }
                const limits = mode === 'accessors' ? {} : original
                if (mode === 'accessors') for (const key of Object.keys(reads)) {
                    Object.defineProperty(limits, key, {
                        get() { return (++reads[key] === 1 ? original : later)[key] },
                    })
                }
                const first = new Toolbar({ limits })
                const second = new Toolbar({ limits: mode === 'shared' ? Object.assign(original, later) : later })
                const host = document.createElement('main')
                document.body.append(host)
                host.append(first.element, second.element)
                const actions = [], trusted = []
                for (const [label, toolbar] of [['first', first], ['second', second]]) {
                    toolbar.onAction = function (action, value) { actions.push([label, action, value, this === toolbar]) }
                    toolbar.element.querySelector('input').addEventListener('input', event => trusted.push([label, event.isTrusted]))
                }
                first.updateScale(.75)
                second.updateScale(3)
                const read = toolbar => {
                    const slider = toolbar.element.querySelector('input')
                    return { min: slider.min, max: slider.max, step: slider.step, value: slider.valueAsNumber,
                        rotation: toolbar.element.querySelectorAll('.oe-cropper-toolbar__btn--rotate-left,.oe-cropper-toolbar__btn--rotate-right').length }
                }
                window.toolbarLimitProbe = { first, second, host, read, reads, actions, trusted }
            }, { entry, mode })
            try {
                const read = () => page.evaluate(() => {
                    const { first, second, read, reads, actions, trusted } = window.toolbarLimitProbe
                    return { first: read(first), second: read(second), reads, actions, trusted }
                })
                const initial = await read()
                assert.deepEqual(initial.first, { min: '0.5', max: '2', step: '0.01', value: .75, rotation: 0 })
                assert.deepEqual(initial.second, { min: '1.5', max: '4', step: '0.01', value: 3, rotation: 2 })
                assert.deepEqual(initial.actions, [])
                for (const name of ['first', 'second']) {
                    await page.evaluate(name => window.toolbarLimitProbe[name].element.querySelector('input').focus(), name)
                    await page.keyboard.press('End')
                    await page.keyboard.press('Home')
                }
                const final = await read()
                assert.equal(final.first.value, .5)
                assert.equal(final.second.value, 1.5)
                assert.deepEqual(final.actions, [['first', 'zoom', 2, true], ['first', 'zoom', .5, true],
                    ['second', 'zoom', 4, true], ['second', 'zoom', 1.5, true]])
                assert.deepEqual(final.trusted, [['first', true], ['first', true], ['second', true], ['second', true]])
                const count = mode === 'accessors' ? 1 : 0
                assert.deepEqual(final.reads, { minScale: count, maxScale: count, allowRotation: count })
            } finally {
                await page.evaluate(() => {
                    const { first, second, host } = window.toolbarLimitProbe
                    first.destroy()
                    second.destroy()
                    host.remove()
                    delete window.toolbarLimitProbe
                })
            }
        }
    })
}


for (const entry of ['/src/index.js', '/dist/src/index.js']) {
    testInBrowser('custom interaction context snapshots preserve actual crop geometry (' + entry + ')', async page => {
        await page.evaluate(async entry => {
            const { Cropper } = await import(entry)
            const source = document.createElement('canvas')
            source.width = 64
            source.height = 48
            const paint = source.getContext('2d')
            paint.fillStyle = '#ff0000'
            paint.fillRect(0, 0, 32, 48)
            paint.fillStyle = '#0000ff'
            paint.fillRect(32, 0, 32, 48)
            const host = document.createElement('main')
            host.className = 'oe-cropper-container'
            host.style.width = '64px'
            document.body.append(host)
            const contexts = []
            const handler = () => ({ enabled: true, attach(ctx) { contexts.push(ctx) }, detach() {} })
            const cropper = new Cropper({
                source: source.toDataURL(), container: host, viewportSize: { width: 64, height: 48 },
                shape: { type: 'free' }, interactions: [], limits: { minScale: .5, maxScale: 2, allowRotation: true },
                output: { width: 64, height: 48, format: 'image/png' },
                customInteractions: [handler(), handler()],
            })
            await new Promise((resolve, reject) => {
                cropper.once('ready', resolve)
                cropper.once('error', ({ error }) => reject(error))
            })
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
            const changes = []
            cropper.on('change', ({ transform }) => changes.push(transform))
            const [first, second] = contexts
            const size = first.viewportSize
            const limits = first.limits
            const imageSize = first.imageSize
            const transform = first.getTransform()
            size.width = 32
            limits.maxScale = .75
            limits.allowRotation = false
            imageSize.width = 8
            transform.x = 100
            const read = () => ({
                sizes: [first.viewportSize, second.viewportSize],
                limits: [first.limits, second.limits],
                images: [first.imageSize, second.imageSize],
                transform: cropper.getTransform(),
                preview: [cropper.element.clientWidth, cropper.element.clientHeight],
                local: { size, limits, imageSize, transform },
                changes: [...changes],
            })
            window.contextSnapshotProbe = { cropper, host, read, first, source }
        }, entry)
        try {
            const read = () => page.evaluate(() => window.contextSnapshotProbe.read())
            const limits = { minScale: .5, maxScale: 2, allowRotation: true }
            const originalSize = { width: 64, height: 48 }
            const initial = await read()
            assert.deepEqual(initial.sizes, [originalSize, originalSize])
            assert.deepEqual(initial.limits, [limits, limits])
            assert.deepEqual(initial.images, [originalSize, originalSize])
            assert.deepEqual(initial.transform, { x: 0, y: 0, scale: 1, rotation: 0 })
            assert.deepEqual(initial.preview, [64, 48])
            assert.deepEqual(initial.changes, [])
            const pixels = await page.evaluate(async () => {
                const { cropper, source } = window.contextSnapshotProbe
                const blob = await cropper.crop()
                const bitmap = await createImageBitmap(blob)
                const output = document.createElement('canvas')
                output.width = bitmap.width
                output.height = bitmap.height
                const context = output.getContext('2d')
                context.drawImage(bitmap, 0, 0)
                bitmap.close()
                const expected = source.getContext('2d').getImageData(0, 0, 64, 48).data
                const actual = context.getImageData(0, 0, 64, 48).data
                return { size: [output.width, output.height],
                    differences: actual.reduce((count, value, index) => count + (value !== expected[index]), 0),
                    changes: window.contextSnapshotProbe.read().changes }
            })
            assert.deepEqual(pixels, { size: [64, 48], differences: 0, changes: [] })
            await page.evaluate(() => {
                const { first } = window.contextSnapshotProbe
                first.setTransform({ x: 2, y: 3, scale: 1.5, rotation: 20 })
            })
            assert.deepEqual((await read()).transform, { x: 2, y: 3, scale: 1.5, rotation: 20 })
            await page.evaluate(() => { window.contextSnapshotProbe.host.style.width = '48px' })
            await page.waitForFunction(() => window.contextSnapshotProbe.read().sizes.every(size => size.width === 48))
            const resized = await read()
            assert.deepEqual(resized.sizes, [{ width: 48, height: 48 }, { width: 48, height: 48 }])
            assert.deepEqual(resized.preview, [48, 48])
            assert.deepEqual(resized.limits, [limits, limits])
            assert.deepEqual(resized.local, {
                size: { width: 32, height: 48 }, limits: { minScale: .5, maxScale: .75, allowRotation: false },
                imageSize: { width: 8, height: 48 }, transform: { x: 100, y: 0, scale: 1, rotation: 0 },
            })
        } finally {
            await page.evaluate(() => {
                const { cropper, host } = window.contextSnapshotProbe
                cropper.destroy()
                host.remove()
                delete window.contextSnapshotProbe
            })
        }
    })
}
