// @ts-check
/**
 * 派生缓存的磁盘那一层（2026-12-06，issue #184）。
 *
 * 这些用例守的不是「快不快」，是**「什么时候不许用盘上那份」**：
 * 凭据对不上、文件坏了、格式换了，都必须老老实实重算。拿旧报告当新的，
 * 比多算 0.9 秒严重得多。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deriveSelf, resetDeriveCache, setDeriveDiskCache } from '../lib/derive.js'
import { DERIVE_CACHE_FILE, DERIVE_CACHE_FORMAT, installDeriveCache } from '../lib/derivecache.js'

/** 落盘是下一个 tick 的事，等它一下。 */
const settle = () => new Promise((r) => setTimeout(r, 60))

/**
 * 每个用例都自己拿一个临时目录，用完删掉；最后一定要卸挂钩，
 * 否则同进程后面的用例会莫名其妙读到这个目录。
 * @param {(ctx: { root: string, file: string, cache: ReturnType<typeof installDeriveCache> }) => Promise<void>} fn
 */
async function withCache(fn) {
  const root = await mkdtemp(join(tmpdir(), 'fish-derive-cache-'))
  const cache = installDeriveCache(root)
  const file = join(root, DERIVE_CACHE_FILE)
  try {
    setDeriveDiskCache(cache)
    resetDeriveCache()
    await fn({ root, file, cache })
  } finally {
    setDeriveDiskCache(null)
    resetDeriveCache()
    await rm(root, { recursive: true, force: true })
  }
}

test('算完落盘：下一个进程第一次派生直接拿盘上那份，不再重算', async () => {
  await withCache(async ({ file }) => {
    const first = deriveSelf([], { growthDays: 30 })
    assert.equal(typeof first.day, 'number')
    await settle()
    assert.ok(existsSync(file), '算完应当写一份到盘上')

    const saved = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(saved.fmt, DERIVE_CACHE_FORMAT)
    assert.equal(typeof saved.key, 'string')
    // 改一个只有缓存里才可能出现的值：如果第二个进程真的用了缓存，就会读到它。
    saved.model.name = '盘上那份'
    await writeFile(file, JSON.stringify(saved), 'utf8')

    resetDeriveCache() // 模拟「进程重启」：内存里那份没了
    const again = deriveSelf([], { growthDays: 30 })
    assert.equal(again.name, '盘上那份')
  })
})

test('凭据对不上就重算：盘上那份一个字都不用', async () => {
  await withCache(async ({ file }) => {
    deriveSelf([], { growthDays: 30 })
    await settle()
    const saved = JSON.parse(await readFile(file, 'utf8'))
    saved.model.name = '不该被用到的旧报告'
    saved.key = 'another-key'
    await writeFile(file, JSON.stringify(saved), 'utf8')

    resetDeriveCache()
    const again = deriveSelf([], { growthDays: 30 })
    assert.notEqual(again.name, '不该被用到的旧报告')
  })
})

test('文件坏了、格式换了，都当没有', async () => {
  await withCache(async ({ file }) => {
    await writeFile(file, '{"fmt":1,"key":', 'utf8') // 写了一半的 JSON
    const a = deriveSelf([], { growthDays: 30 })
    assert.equal(typeof a.day, 'number')

    await settle()
    const saved = JSON.parse(await readFile(file, 'utf8'))
    saved.fmt = DERIVE_CACHE_FORMAT + 1 // 派生逻辑改过，旧报告作废
    saved.model.name = '旧格式'
    await writeFile(file, JSON.stringify(saved), 'utf8')

    resetDeriveCache()
    const b = deriveSelf([], { growthDays: 30 })
    assert.notEqual(b.name, '旧格式')
  })
})

test('显式传 now 的调用既不读盘也不写盘：它要的就是那一刻', async () => {
  await withCache(async ({ file }) => {
    deriveSelf([], { growthDays: 30, now: Date.now() })
    await settle()
    assert.equal(existsSync(file), false)
  })
})

test('不装挂钩时回到纯内存：不产生文件，也不报错', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fish-derive-cache-off-'))
  try {
    setDeriveDiskCache(null)
    resetDeriveCache()
    const m = deriveSelf([], { growthDays: 30 })
    assert.equal(typeof m.day, 'number')
    await settle()
    assert.equal(existsSync(join(root, DERIVE_CACHE_FILE)), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
