/**
 * 档案库的原文来源。
 *
 * 为什么单独一层：档案只该有一个“原文源”。用户可能同时装 trillion-context
 * 或别的长期上下文插件，它们也存原话；两套各写一份，既浪费空间，又会在
 * 检索时给出不一致的原文。这里只做“选谁”，不碰具体的读写实现。
 *
 * 边界：native 是当前唯一接通的 provider；检测到 trillion 时明确回“未接”，
 * 而不是退回 native 再写一份。auto 只负责检测，不自动安装/调用外部插件。
 */
// @ts-check
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readJson } from './store.js'

export const PROVIDER_NATIVE = 'native'
export const PROVIDER_TRILLION = 'trillion'
export const PROVIDER_VALUES = ['auto', PROVIDER_NATIVE, PROVIDER_TRILLION]
export const TRILLION_CHOICES = ['unset', 'local', 'trillion', 'both']

const DETECT_TTL = 60_000
let detectCache = null

const NATIVE = Object.freeze({
  id: PROVIDER_NATIVE,
  label: '本机对话原文',
  available: true,
  reason: '',
  needsChoice: false,
})

const TRILLION_UNCONNECTED = Object.freeze({
  id: PROVIDER_TRILLION,
  label: 'trillion-context 原文账本',
  available: false,
  reason: '检测到 trillion-context 的原文账本，但两边还没接上；为免同一段原话存两份，原生档案先不写。',
  needsChoice: false,
})

// 用户选了“两个都用”：本地照写，同时保留 trillion。明确告知会重复，不假装没这回事。
const NATIVE_BOTH = Object.freeze({
  id: PROVIDER_NATIVE,
  label: '本机对话原文（同时保留 trillion）',
  available: true,
  reason: '你选了“两个都用”：本地会继续记一份原文；trillion 如果也有原文账本，会多一份、工具面也可能多一个检索入口。',
  needsChoice: false,
  duplicate: true,
})

// 检测到 trillion、但用户还没选：先停写，避免默认又写一份；UI 给三选一。
const NEEDS_CHOICE = Object.freeze({
  id: PROVIDER_TRILLION,
  label: 'trillion-context（待选择）',
  available: false,
  reason: '检测到 trillion-context。它可能也有一份原文账本；先选“用本地 / 只用 trillion / 两个都用”，再决定写不写。',
  needsChoice: true,
})

function looksLikeTrillion(name) {
  return /(?:^|\/)(?:@mochi-fish\/)?trillion-context$/.test(String(name || ''))
}

function currentProfileDir() {
  try {
    const here = fileURLToPath(import.meta.url).replace(/\\/g, '/')
    const m = /\/profiles\/([^/]+)\/node_modules\//.exec(here)
    if (m) return join(homedir(), '.dsh', 'profiles', m[1])
  } catch {
    // 源码目录跑测试时没有 profile 路径，退回 env。
  }
  const name = process.env.DSH_PROFILE || process.env.DSH_PROFILE_NAME || ''
  if (name) return join(homedir(), '.dsh', 'profiles', String(name))
  return ''
}

async function profileHasTrillion(profileDir) {
  if (!profileDir) return false
  const pkg = await readJson(join(profileDir, 'package.json'), null)
  const names = [
    ...Object.keys(pkg?.dependencies || {}),
    ...Object.keys(pkg?.bundles || {}),
    ...(Array.isArray(pkg?.bundles) ? pkg.bundles : []),
  ]
  if (names.some(looksLikeTrillion)) return true
  return (
    fs.existsSync(join(profileDir, 'node_modules', '@mochi-fish', 'trillion-context', 'package.json')) ||
    fs.existsSync(join(profileDir, 'node_modules', 'trillion-context', 'package.json'))
  )
}

async function detectHasTrillion() {
  if (detectCache && Date.now() - detectCache.at < DETECT_TTL) return detectCache.has
  const has = await profileHasTrillion(currentProfileDir())
  detectCache = { at: Date.now(), has }
  return has
}

/** 清掉检测缓存；配置里明确改了 provider 或用户选了 trillion 方案时用。 */
export function clearArchiveProviderCache() {
  detectCache = null
}

/**
 * @param {string} root
 * @param {any} cfg
 * @returns {Promise<{id:string,label:string,available:boolean,reason:string,needsChoice:boolean,duplicate?:boolean}>}
 */
export async function resolveArchiveProvider(root, cfg) {
  const mode = String(cfg?.archive?.provider || 'auto')
  if (mode === PROVIDER_NATIVE) return NATIVE
  if (mode === PROVIDER_TRILLION) return TRILLION_UNCONNECTED
  const has = await detectHasTrillion()
  if (!has) return NATIVE
  const choice = String(cfg?.archive?.trillionChoice || 'unset')
  if (choice === 'local') return NATIVE
  if (choice === 'both') return NATIVE_BOTH
  if (choice === 'trillion') return TRILLION_UNCONNECTED
  return NEEDS_CHOICE
}

/** 只给 UI / 诊断用，不带原文。 */
export async function archiveProviderInfo(root, cfg) {
  const p = await resolveArchiveProvider(root, cfg)
  return {
    id: p.id,
    label: p.label,
    available: p.available,
    reason: p.reason,
    needsChoice: p.needsChoice === true,
    choice: String(cfg?.archive?.trillionChoice || 'unset'),
    mode: String(cfg?.archive?.provider || 'auto'),
    duplicate: p.duplicate === true,
  }
}
