// 档案 Provider / 旧会话导入的边界测试。
// 为什么单独测：导入会一次写很多轮，且 provider 选错会写第二份原文；
// 这里不碰真实 ~/.dsh/sessions，只用临时 root 和明确 provider。
import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import * as zlibMod from 'node:zlib'

// zstd 只有 Node 22+ 才有；CI 的 Node 20 跑不了这几条，按运行时跳过而不是让整份文件语法失败。
const zstdCompressSync = typeof zlibMod.zstdCompressSync === 'function' ? zlibMod.zstdCompressSync : null
const ZSTD_SKIP = zstdCompressSync ? false : '这个 Node 运行时没有 zstd（Node 22+ 才有）'
import {
  PROVIDER_NATIVE,
  PROVIDER_TRILLION,
  clearArchiveProviderCache,
  resolveArchiveProvider,
  archiveProviderInfo,
} from '../lib/archive-provider.js'
import { importSession, importSessions, startImportJob, getImportJob, cancelImportJob, listImportCandidates } from '../lib/archive-import.js'
import { searchFrames } from '../lib/archive.js'

async function tempRoot() {
  return fsp.mkdtemp(join(os.tmpdir(), 'fish-archive-import-'))
}

async function writeConfig(root, patch) {
  await fsp.writeFile(join(root, 'config.json'), JSON.stringify(patch), 'utf8')
}

test('provider：native 明确可用，trillion 明确未接', async () => {
  const root = await tempRoot()
  try {
    clearArchiveProviderCache()
    const native = await resolveArchiveProvider(root, { archive: { provider: PROVIDER_NATIVE } })
    assert.equal(native.id, PROVIDER_NATIVE)
    assert.equal(native.available, true)

    const trillion = await resolveArchiveProvider(root, { archive: { provider: PROVIDER_TRILLION } })
    assert.equal(trillion.id, PROVIDER_TRILLION)
    assert.equal(trillion.available, false)
    assert.match(trillion.reason, /还没接上/)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('provider：auto 在没有 trillion 的环境里回 native', async () => {
  const root = await tempRoot()
  try {
    clearArchiveProviderCache()
    const p = await resolveArchiveProvider(root, { archive: { provider: 'auto' } })
    assert.equal(p.id, PROVIDER_NATIVE)
  } finally {
    clearArchiveProviderCache()
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('providerInfo 返回 id/label/available/reason 与选择状态', async () => {
  const root = await tempRoot()
  try {
    const info = await archiveProviderInfo(root, { archive: { provider: PROVIDER_NATIVE } })
    assert.deepEqual(Object.keys(info).sort(), ['available', 'choice', 'duplicate', 'id', 'label', 'mode', 'needsChoice', 'reason'])
    assert.equal(info.id, PROVIDER_NATIVE)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('导入保留旧会话里的 scene/speaker/identity', { skip: ZSTD_SKIP }, async () => {
  const root = await tempRoot()
  try {
    await writeConfig(root, { archive: { enabled: true, provider: PROVIDER_NATIVE } })
    const file = join(root, 'one.zstd')
    const raw = [
      { type: 'turn/start', time: 1764700000000 },
      {
        type: 'user/message',
        time: 1764700000001,
        data: {
          message: {
            source: { kind: 'user', scene: 'group', speakerName: '小月' },
            content: [{ type: 'text', text: '熬夜没什么，我天天三点睡。' }],
          },
        },
      },
      {
        type: 'assistant/message',
        time: 1764700000002,
        data: { message: { content: [{ type: 'text', text: '嗯，知道了。' }] } },
      },
      { type: 'turn/end', time: 1764700000003, seq: 7 },
    ].map((x) => JSON.stringify(x)).join('\n') + '\n'
    await fsp.writeFile(file, zstdCompressSync(Buffer.from(raw)))
    const one = await importSession(root, 'sess-source', { file })
    assert.equal(one.ok, true)
    assert.equal(one.imported, 1)
    const found = await searchFrames(root, { query: '熬夜' })
    const row = found.rows[0]
    assert.equal(row.scene, 'group')
    assert.equal(row.turns[0].speaker, '小月')
    assert.equal(row.turns[0].identity, 'other')
    assert.equal(row.turns[1].role, 'her')
    assert.equal(row.originSeq, 7)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('导入可按批指定来源，不把整批都当成主人', { skip: ZSTD_SKIP }, async () => {
  const root = await tempRoot()
  try {
    await writeConfig(root, { archive: { enabled: true, provider: PROVIDER_NATIVE } })
    const file = join(root, 'batch.zstd')
    const raw = [
      { type: 'turn/start', time: 1764700000000 },
      {
        type: 'user/message',
        time: 1764700000001,
        data: {
          message: {
            source: { kind: 'user', scene: 'desk', clientTimeZone: 'Asia/Shanghai' },
            content: [{ type: 'text', text: '这是一段转述。' }],
          },
        },
      },
      { type: 'turn/end', time: 1764700000002 },
    ].map((x) => JSON.stringify(x)).join('\n') + '\n'
    await fsp.writeFile(file, zstdCompressSync(Buffer.from(raw)))
    const one = await importSession(root, 'sess-batch', { file, scene: 'external' })
    assert.equal(one.ok, true)
    const found = await searchFrames(root, { query: '转述' })
    const row = found.rows[0]
    assert.equal(row.scene, 'external')
    assert.equal(row.turns[0].role, 'other')
    assert.equal(row.turns[0].identity, 'other')
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('导入来源只认预设值，乱填不启动任务', async () => {
  const root = await tempRoot()
  try {
    await writeConfig(root, { archive: { enabled: true, provider: PROVIDER_NATIVE } })
    const r = await startImportJob(root, ['sess-any'], { scene: '随便' })
    assert.equal(r.ok, false)
    assert.match(r.error, /不认识的来源/)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('档案没开时导入直接拒绝，不读会话文件', async () => {
  const root = await tempRoot()
  try {
    await writeConfig(root, { archive: { enabled: false } })
    const r = await importSessions(root, ['s-nope'])
    assert.equal(r.ok, false)
    assert.match(r.error, /档案没开/)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('档案开了但找不到会话文件时逐个返回失败，不抛出', async () => {
  const root = await tempRoot()
  try {
    await writeConfig(root, { archive: { enabled: true, provider: 'native' } })
    const r = await importSessions(root, ['s-nope'])
    assert.equal(r.ok, true)
    assert.equal(r.results.length, 1)
    assert.equal(r.results[0].ok, false)
    assert.match(r.results[0].error, /找不到/)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('后台导入：先返回 job，可取消，已写的保留', async () => {
  const root = await tempRoot()
  try {
    await writeConfig(root, { archive: { enabled: true, provider: 'native' } })
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const started = await startImportJob(root, ['s1'], {
      run: async (_root, _ids, opts) => {
        opts.onProgress({ phase: 'session-start', index: 0, total: 1, sessionId: 's1' })
        opts.onProgress({ phase: 'turn', index: 0, total: 1, sessionId: 's1', imported: 1 })
        await gate
        if (opts.shouldStop()) return { ok: false, cancelled: true, results: [] }
        return { ok: true, results: [{ ok: true, sessionId: 's1', imported: 1 }] }
      },
    })
    assert.equal(started.ok, true)
    assert.equal(started.job.status, 'running')
    const running = getImportJob(started.jobId)
    assert.equal(running.total, 1)
    assert.equal(running.current, 's1')
    const cancelled = cancelImportJob(started.jobId)
    assert.equal(cancelled.status, 'running')
    release()
    await new Promise((resolve) => setTimeout(resolve, 120))
    const done = getImportJob(started.jobId)
    assert.equal(done.status, 'cancelled')
    assert.equal(done.finishedAt > 0, true)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('读取旧会话：只列鱼家（含归档），不列别的项目', { skip: ZSTD_SKIP }, async () => {
  const root = await tempRoot()
  const sessions = await tempRoot()
  const archived = await tempRoot()
  const clean = () => Promise.all([root, sessions, archived].map((p) => fsp.rm(p, { recursive: true, force: true })))
  try {
    const write = async (base, scope, dir, cwd, title) => {
      const d = join(base, scope, dir)
      await fsp.mkdir(d, { recursive: true })
      const lines = [
        { type: 'session', version: 4, id: dir.replace(/^session-/, ''), createdAt: 1, cwd },
        { type: 'session/title', time: 2, data: { title } },
      ].map((x) => JSON.stringify(x)).join('\n') + '\n'
      await fsp.writeFile(join(d, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines)))
    }
    await write(sessions, '--scope-fish--', 'session-aaa', join(root, 'home'), '鱼家新房')
    await write(sessions, '--scope-deepseekagent--', 'session-bbb', join(os.tmpdir(), 'not-fish-project'), '工程会话')
    // 归档里的目录名不带 session- 前缀，按 id 也要找得到。
    await write(archived, '--scope-fish--', 'fish-wake-old', root, '鱼家旧房')
    await write(archived, '--scope-other--', 'session-ccc', join(os.tmpdir(), 'other-project'), '别家会话')
    // 换过电脑：旧会话头里的 cwd 还是旧机器的路径，也要认得出来。
    await write(archived, '--scope-old-pc--', 'session-oldpc', 'C:\\Users\\OLD\\.dsh-fish\\home', '旧电脑的家')

    const got = await listImportCandidates(root, { fishRoot: root, liveRoot: sessions, sessionRoots: [sessions, archived] })
    assert.deepEqual(got.candidates.map((c) => c.sessionId).sort(), ['aaa', 'fish-wake-old', 'oldpc'])
    const old = got.candidates.find((c) => c.sessionId === 'fish-wake-old')
    assert.equal(old.archived, true)
    assert.equal(old.title, '鱼家旧房')
    assert.equal(got.candidates.find((c) => c.sessionId === 'aaa').archived, false)
  } finally {
    await clean()
  }
})

test('后台导入：进度与完成结果', async () => {
  const root = await tempRoot()
  try {
    await writeConfig(root, { archive: { enabled: true, provider: 'native' } })
    const started = await startImportJob(root, ['s1'], {
      run: async (_root, _ids, opts) => {
        opts.onProgress({ phase: 'session-start', index: 0, total: 1, sessionId: 's1' })
        opts.onProgress({ phase: 'turn', index: 0, total: 1, sessionId: 's1', imported: 2 })
        opts.onProgress({ phase: 'session-done', index: 1, total: 1, sessionId: 's1', imported: 2, ok: true })
        return { ok: true, results: [{ ok: true, sessionId: 's1', imported: 2 }] }
      },
    })
    assert.equal(started.ok, true)
    await new Promise((resolve) => setTimeout(resolve, 80))
    const job = getImportJob(started.jobId)
    assert.equal(job.status, 'done')
    assert.equal(job.done, 1)
    assert.equal(job.imported, 2)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('档案没开时单会话导入报失败，不谎报 0 帧成功', { skip: ZSTD_SKIP }, async () => {
  const root = await tempRoot()
  try {
    await writeConfig(root, { archive: { enabled: false, provider: 'native' } })
    const file = join(root, 'off.zstd')
    const raw = [
      { type: 'turn/start', time: 1764700000000 },
      {
        type: 'user/message',
        time: 1764700000001,
        data: { message: { source: { kind: 'user', scene: 'desk' }, content: [{ type: 'text', text: '这一句写不进去。' }] } },
      },
      { type: 'turn/end', time: 1764700000002 },
    ].map((x) => JSON.stringify(x)).join('\n') + '\n'
    await fsp.writeFile(file, zstdCompressSync(Buffer.from(raw)))
    const one = await importSession(root, 'sess-off', { file })
    assert.equal(one.ok, false)
    assert.equal(one.imported, 0)
    assert.match(String(one.error), /没写进去/)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('同一份会话导两次：第二次只报重复，不算失败', { skip: ZSTD_SKIP }, async () => {
  const root = await tempRoot()
  try {
    await writeConfig(root, { archive: { enabled: true, provider: 'native' } })
    const file = join(root, 'twice.zstd')
    const raw = [
      { type: 'turn/start', time: 1764700000000 },
      {
        type: 'user/message',
        time: 1764700000001,
        data: { message: { source: { kind: 'user', scene: 'desk' }, content: [{ type: 'text', text: '只该记一遍。' }] } },
      },
      { type: 'turn/end', time: 1764700000002 },
    ].map((x) => JSON.stringify(x)).join('\n') + '\n'
    await fsp.writeFile(file, zstdCompressSync(Buffer.from(raw)))
    const first = await importSession(root, 'sess-twice', { file })
    assert.equal(first.ok, true)
    assert.equal(first.imported, 1)
    const second = await importSession(root, 'sess-twice', { file })
    assert.equal(second.ok, true)
    assert.equal(second.imported, 0)
    assert.equal(second.skipped, 1)
    const found = await searchFrames(root, { query: '只该记一遍' })
    assert.equal(found.rows.length, 1)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})
