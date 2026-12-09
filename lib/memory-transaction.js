import crypto from 'node:crypto'
import path from 'node:path'
import { paths, readJson, writeAtomic } from './store.js'

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
const file = root => path.join(paths(root).root, 'memory-transfer.json')
export const memoryTransferStatus = root => readJson(file(root), null)

/** Both endpoints stay frozen until the verified target is the sole live owner. */
export async function transferMemory({ root, from, to, source, target, pause, commit }) {
  let journal = await memoryTransferStatus(root)
  if (journal && journal.phase !== 'complete' && (journal.from !== from || journal.to !== to)) throw new Error('finish the pending memory transfer before choosing another backend')
  if (!journal || journal.phase === 'complete') journal = { id: crypto.randomUUID(), from, to, phase: 'prepared', startedAt: new Date().toISOString() }
  const save = async patch => { journal = { ...journal, ...patch }; await writeAtomic(file(root), JSON.stringify(journal)) }
  await save({ error: null })
  await pause(journal)
  try {
    await source.freeze?.()
    let snapshot
    if (journal.backup) {
      const backup = await readJson(journal.backup, null)
      if (!backup?.snapshot || hash(backup.snapshot) !== journal.hash || backup.hash !== journal.hash) throw new Error('memory transfer backup is missing or corrupt; source cleanup is blocked')
      snapshot = backup.snapshot
    } else {
      snapshot = await source.exportSnapshot()
      const backup = await source.backup(snapshot, journal.id)
      // A local verified recovery copy is mandatory even for an external provider.
      const local = await target.backup(snapshot, journal.id)
      const localFile = from === 'native' ? backup : local
      await save({ backup: typeof localFile === 'string' ? localFile : localFile.file, hash: hash(snapshot), count: snapshot.entries.length, phase: 'backed-up' })
    }
    if (['prepared', 'backed-up'].includes(journal.phase)) {
      const staged = await target.stage(snapshot, journal.id)
      if (staged?.hash !== journal.hash || staged.count !== journal.count) throw new Error('target memory verification failed; source retained')
      await save({ phase: 'staged' })
    }
    if (journal.phase === 'staged') {
      await source.removeSource(snapshot, journal.id)
      await save({ phase: 'source-removed' })
    }
    if (journal.phase === 'source-removed') {
      await target.activate(journal.id)
      await save({ phase: 'activated' })
    }
    await commit(to)
    await save({ phase: 'complete', completedAt: new Date().toISOString(), error: null })
    return journal
  } catch (error) {
    await save({ error: String(error?.message || error).slice(0, 240) })
    throw error
  }
}
