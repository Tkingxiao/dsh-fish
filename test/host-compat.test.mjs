import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { hostCapabilities, safeGet } from '../lib/host-compat/services.js'

const context = services => ({ get: name => services[name] })

test('capability diagnostics contain contracts only and tolerate unavailable optional services', () => {
  const ctx = context({ connection: { admit() {}, secret: 'do-not-export' }, sessionController: { resolveAgent() {} },
    webServer: { register() {} }, tools: { register() {} } })
  assert.deepEqual(hostCapabilities(ctx), { httpAuth: 'connection.admit', agentResolver: 'sessionController.resolveAgent',
    routes: true, tools: true, questions: false })
  assert.ok(!JSON.stringify(hostCapabilities(ctx)).includes('do-not-export'))
  assert.equal(safeGet({ get() { throw new Error('not injected') } }, 'optional'), null)
})

test('Host adapters do not depend on Fish business modules; private resolver access stays inside adapter', async () => {
  for (const file of await readdir(new URL('../lib/host-compat/', import.meta.url))) {
    if (!file.endsWith('.js')) continue
    const source = await readFile(new URL('../lib/host-compat/' + file, import.meta.url), 'utf8')
    const imports = [...source.matchAll(/^import\s+.*?from\s+['"]([^'"]+)['"]/gm)].map(match => match[1])
    assert.ok(imports.every(path => path.startsWith('./') || path.startsWith('node:')), file + ' couples Host wiring to business logic')
  }
  for (const file of await readdir(new URL('../lib/', import.meta.url))) {
    if (!file.endsWith('.js')) continue
    const source = await readFile(new URL('../lib/' + file, import.meta.url), 'utf8')
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    assert.doesNotMatch(code, /\.agents\??\.resolveAgent|\.requestRejection\s*\(/, file + ' bypasses the compatibility adapter')
  }
})
