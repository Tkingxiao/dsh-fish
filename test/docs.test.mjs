// 文档要随包一起发出去，链接也要在 npm 页面上点得开。
// 起因（2026-11-14）：1.0.1 加了 docs/插件约定.md，`files` 白名单里却没有 docs ——
// 装了这个包的人手里没有那份文档；README 里又是相对链接，在 npm 页面上指向一个打不开的地址。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

function covered(files, target) {
  return files.some((f) => !f.includes('*') && (target === f || target.startsWith(`${f}/`)))
}

function markdownFiles(dir) {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const name = `${dir}/${entry.name}`
    return entry.isDirectory() ? markdownFiles(name) : entry.name.endsWith('.md') ? [name] : []
  })
}

test('docs/ 下的每一篇都进包，不留下只在仓库里能看的文档', () => {
  const { files } = JSON.parse(read('package.json'))
  const names = markdownFiles('docs')
  assert.ok(names.length > 0, 'docs/ 下应该有文档')
  for (const name of names) {
    assert.ok(covered(files, name), `${name} 没进 files 白名单，装了这个包的人打不开它`)
  }
})

test('README 与变更摘要指到 docs/ 的链接使用绝对地址，兼容 npm 页面', () => {
  for (const file of ['README.md', 'README_en.md', 'CHANGELOG.md']) {
    const relative = [...read(file).matchAll(/\]\((?:\.\/)?(docs\/[^)\s#]+)\)/g)].map((m) => m[1])
    assert.deepEqual(relative, [], `${file} 中这些链接在 npm 上会 404：${relative.join('、')}`)
  }
})

test('发布说明集中归档，每版均有索引，当前包版本可查', () => {
  const notes = markdownFiles('docs/releases').filter((name) => /\/RELEASE-NOTES-[^/]+\.md$/.test(name))
  const index = read('docs/releases/README.md')
  const { version } = JSON.parse(read('package.json'))
  assert.ok(notes.includes(`docs/releases/RELEASE-NOTES-${version}.md`))
  assert.ok(existsSync(join(root, 'docs/releases/CHANGELOG.md')))
  assert.deepEqual(readdirSync(root).filter((name) => /^RELEASE-NOTES-.*\.md$/.test(name)), [])
  for (const name of notes) {
    assert.ok(index.includes(`](${name.slice('docs/releases/'.length)})`), `${name} 没有进入发布索引`)
  }
})

test('文档导航与发布记录中的文件链接可以在仓库中解析', () => {
  const files = ['README.md', 'README_en.md', 'CHANGELOG.md', 'CONTRIBUTING.md', ...markdownFiles('docs')]
  const prefix = 'https://github.com/mochi-fish/dsh-fish/blob/main/'
  for (const file of files) {
    const md = read(file).replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '').replace(/`+[^`\n]*`+/g, '')
    for (const match of md.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = decodeURIComponent(match[1].split('#')[0])
      if (!target || (/^[a-z]+:/i.test(target) && !target.startsWith(prefix))) continue
      const local = target.startsWith(prefix) ? target.slice(prefix.length) : join(dirname(file), target)
      assert.ok(existsSync(join(root, local)), `${file} 指向不存在的文件：${target}`)
    }
  }
})
