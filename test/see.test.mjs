// @ts-check
/**
 * see.test.mjs —— 图片锚点（2026-12-03）
 *
 * 守住四件事，任何一条破了都算改坏：
 *   1. 形状校验：sha / ext / at 不合规一律拒，不落半截字段；
 *   2. 只挑他发来的、30 分钟内、还没被引用过的那一张；
 *   3. 晋升是复制到 home/keepsakes/（跟着屋子走），media/ 三天后被 sweep 也不影响；
 *   4. 召回把那句话和图一起摆出来，但**只给相对路径、不给像素**。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalizeSee } from '../lib/schema.js'
import { attachSee, pickFreshImage, promoteSee, seeRelOf, seeAbsOf, usedShas, SEE_WINDOW_MS } from '../lib/see.js'
import { searchEvents, renderRecall } from '../lib/recall.js'

const SHA = 'a'.repeat(64)
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)])

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'fish-see-'))
  try { return await fn(root) } finally { await rm(root, { recursive: true, force: true }) }
}

async function putMedia(root, name, { ageMs = 0, buf = PNG } = {}) {
  const dir = join(root, 'media')
  await mkdir(dir, { recursive: true })
  const p = join(dir, name)
  await writeFile(p, buf)
  if (ageMs) {
    const t = new Date(Date.now() - ageMs)
    await utimes(p, t, t)
  }
  return p
}

test('形状：合规的 see 被规整，不合规的一律 null', () => {
  assert.deepEqual(
    normalizeSee({ sha: SHA, ext: 'JPEG', at: '2026-12-03T01:02:03.000Z', 别的: 1 }),
    { sha: SHA, ext: 'jpg', at: '2026-12-03T01:02:03.000Z' },
  )
  assert.equal(normalizeSee({ sha: 'zz', ext: 'png', at: '2026-12-03' }), null, 'sha 不像哈希')
  assert.equal(normalizeSee({ sha: SHA, ext: 'exe', at: '2026-12-03' }), null, '扩展名不在白名单')
  assert.equal(normalizeSee({ sha: SHA, ext: 'png', at: '昨天' }), null, '时间不是 ISO 形状')
  assert.equal(normalizeSee(null), null)
})

test('挑选：只认 him- 开头、窗口内、还没被引用过的；旧图和他之外的前缀不算', async () => {
  await withRoot(async (root) => {
    await putMedia(root, 'her-shot.png')
    await putMedia(root, 'him-old.png', { ageMs: SEE_WINDOW_MS + 60_000 })
    const picked = await pickFreshImage(root, [])
    assert.equal(picked, null, '她自己的截图与过期的图都不该被挑中')

    const fresh = await putMedia(root, 'him-1.png')
    const got = await pickFreshImage(root, [])
    assert.ok(got, '新鲜的 him- 图应该被挑中')
    assert.equal(got.src, fresh)
    assert.equal(got.ext, 'png')
    assert.equal(got.sha, createHash('sha256').update(PNG).digest('hex'))

    // 已经被某条事件引用过 → 不再挑同一张（一条图只挂一次）
    const used = await pickFreshImage(root, [{ see: { sha: got.sha, ext: 'png', at: '2026-12-03' } }])
    assert.equal(used, null)
    assert.equal(usedShas([{ see: { sha: got.sha } }]).has(got.sha), true)
  })
})

test('晋升：复制进 home/keepsakes/<日期>/，幂等，且路径是相对屋子的', async () => {
  await withRoot(async (root) => {
    const src = await putMedia(root, 'him-2.png')
    const see = { sha: SHA, ext: 'png', at: '2026-12-03T04:05:06.000Z' }
    const rel = seeRelOf(see)
    assert.equal(rel, `keepsakes/2026-12-03/${SHA.slice(0, 16)}.png`)

    const a = await promoteSee(root, { ...see, src })
    assert.deepEqual(a, { ok: true, rel })
    const abs = seeAbsOf(root, see)
    assert.equal((await stat(abs)).size, PNG.length)

    // 再晋升一次不重写（幂等）
    const before = (await stat(abs)).mtimeMs
    const b = await promoteSee(root, { ...see, src })
    assert.equal(b.ok, true)
    assert.equal((await stat(abs)).mtimeMs, before)

    // 文件在 home/ 下，而不是 media/
    assert.ok(abs.includes(join('home', 'keepsakes')))
  })
})

test('attachSee：有新鲜图就返回 see 并晋升；没有图返回 null', async () => {
  await withRoot(async (root) => {
    assert.equal(await attachSee(root, []), null, '一张图都没有')

    const src = await putMedia(root, 'him-3.png')
    const see = await attachSee(root, [])
    assert.ok(see, '应该关联上')
    assert.equal(see.ext, 'png')
    assert.match(see.at, /^\d{4}-\d{2}-\d{2}T/)
    assert.equal((await stat(seeAbsOf(root, see))).size, PNG.length, '已晋升进屋子')

    // 这条 see 进事件流之后，同一张图不会再被下一条判断引用
    const again = await attachSee(root, [{ type: 'utterance', text: '今天真好', see }])
    assert.equal(again, null)
  })
})

test('召回：那句话带出图的相对路径，但不注入像素', async () => {
  await withRoot(async (root) => {
    const see = { sha: SHA, ext: 'png', at: '2026-12-03T04:05:06.000Z' }
    const now = Date.now()
    const events = [
      { id: 'ev_a', ts: new Date(now).toISOString(), type: 'utterance', text: '这是最完美的一天', see },
      { id: 'ev_b', ts: new Date(now - 1000).toISOString(), type: 'utterance', text: '今天很普通' },
    ]
    const r = searchEvents(events, '完美', { now })
    assert.equal(r.rows[0].id, 'ev_a')
    assert.deepEqual(r.rows[0].see, see)

    const text = renderRecall(r.rows, {})
    assert.match(text, /当时看着一张图：keepsakes\/2026-12-03\/aaaaaaaaaaaaaaaa\.png/)
    // 只有路径，没有图片块
    assert.equal(typeof text, 'string')
  })
})
