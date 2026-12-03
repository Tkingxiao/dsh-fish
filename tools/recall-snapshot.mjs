/** Verify every imported production source, not only a same-named recall.js. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

export function verifySnapshot(repository, root, commit) {
  const tree = execFileSync('git', ['ls-tree', '-r', '-z', commit, '--', 'lib', 'package.json'], { cwd: repository, encoding: 'utf8' })
  assert.ok(tree, 'Pinned production tree must exist')
  for (const entry of tree.split('\0').filter(Boolean)) {
    const [meta, name] = entry.split('\t')
    const bytes = readFileSync(join(root, name))
    const actual = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
    assert.equal(actual, meta.split(' ')[2], `Snapshot differs: ${name}`)
  }
}
