import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'

test('a directory without a demo index returns 404 and the server stays available', { timeout: 10_000 }, async () => {
    const server = spawn(process.execPath, ['scripts/dev-server.mjs'], {
        cwd: new URL('../', import.meta.url),
        env: { ...process.env, HOST: '127.0.0.1', PORT: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    const closed = once(server, 'exit')
    try {
        const [startup] = await once(server.stdout, 'data')
        const origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
        assert.ok(origin)

        const missing = await fetch(`${origin}/src/`)
        assert.equal(missing.status, 404)
        assert.equal(await missing.text(), 'Not found')
        const demo = await fetch(`${origin}/demo.html`)
        assert.equal(demo.status, 200)
        assert.match(await demo.text(), /Cropper Library Demo/)
    } finally {
        if (server.exitCode === null && server.signalCode === null) server.kill()
        await closed
    }
})
