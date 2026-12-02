// @ts-check
/**
 * observe-config.js —— 观测台生长环境配置、工具白名单与规则裁决路由
 *
 * 路由：
 *   /config · /tools · /rules · /decide
 */

import { readEvents } from './store.js'
import { loadConfig, updateConfig, configFileInfo, validateToolNames, sanitizeToolNames, windowProblem, windowsProblem } from './settings.js'
import { fillSelf, selfPronounFor } from './selfpronoun.js'
import { deriveSelf } from './derive.js'
import { noteSpeakEnabled, speakOn } from './speak.js'
import { noteKeepVersions } from './make.js'
import { refreshSelfDoc } from './selfdoc.js'
import { rulesByLayer } from './rules.js'
import { ruleStatus, offerHistory, pendingOffer, offerLimits } from './unlock.js'
import { recordGrant } from './grant.js'
import { readRestrictState, knownToolNames, ownLayerNames, blockedTools, herToolsNow, herSceneToolsNow, currentAllowTools, refreshToolRestrict } from './restrict.js'
import { bridgeUrl } from './bridgeserve.js'
import { logLine } from './log.js'
import { send, readBody } from './observe-http.js'

/**
 * 这一局收窄真在管的那两份名单（/tools 用）。
 * @returns {{ allowNow: string[]|null, effective: string[]|null, skipped: string[], skippedSure: boolean|null }}
 */
export function toolsNowOf() {
  const allowNow = currentAllowTools()
  const R = /** @type {any} */ (readRestrictState())
  const applied = allowNow !== null && Number(R?.applied) > 0
  return {
    allowNow,
    effective: applied && Array.isArray(R.effective) ? R.effective.slice() : null,
    skipped: applied && Array.isArray(R.skipped) ? R.skipped.slice() : [],
    skippedSure: applied ? R.skippedSure !== false : null,
  }
}

/**
 * @param {import('./types.js').ObserveEnv} env
 * @returns {import('./types.js').ObserveRouteEntry[]}
 */
export function buildConfigRoutes(env) {
  const { ctx, root, syncBridgePort } = env

  return [
    ['/config', async (req, res) => {
      if (req.method === 'GET') {
        const { config } = await loadConfig(root)
        const info = await configFileInfo(root)
        return send(res, 200, { config, file: info })
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        const body = await readBody(req)
        let patch
        try { patch = JSON.parse(body || '{}') } catch { return send(res, 400, { error: 'body 不是合法 JSON' }) }
        const strictTools = patch.strictTools === true
        delete patch.strictTools
        // 收缩确认（issue #191 第九节，2026-12-02）。白名单是**整份替换**的放行名单，
        // 少写一个名字就等于少放行一件工具。报告人那台机器一天里两次把 48 项提交成
        // 玩具列表（想试某个名字认不认），两条会话当场失语、连 bash 都调不动，而它们
        // 自己查不出原因——所以「真子集」这一种提交必须由调用方显式认一次。
        //
        // 认的方式是加 `allowShrink: 'confirm'`：设置页在用户**亲手删掉**某几个名字时带上它，
        // 外部脚本拿一份小列表试形状不会带——那正是要挡住的那一下。
        const allowShrink = patch.allowShrink === 'confirm'
        delete patch.allowShrink
        // 白名单：只允许改"环境"，不允许任何指向她本人的键（test/p5.test.mjs 反查这张表）
        const allowed = ['growthDays', 'wakesPerDay', 'window', 'windows', 'daily', 'diary', 'absenceAfterDays', 'avoid', 'browse', 'bili', 'video', 'comment', 'at', 'people', 'notify', 'chat', 'rooms', 'memory', 'tools', 'observe', 'ui', 'proactive', 'drive', 'interest', 'dream', 'works', 'owner', 'self', 'backup', 'cloud', 'bridge']
        const bad = Object.keys(patch).filter((k) => !allowed.includes(k))
        if (bad.length) {
          logLine('warn', [
            '/config 保存被白名单挡回：',
            `拒了 ${bad.join('、')}`,
            `提交的键 ${Object.keys(patch).join('、')}`,
          ], root)
          return send(res, 400, { error: `这一版还不支持保存：${bad.join('、')}` })
        }
        // 老客户端只发 `window`，新客户端两样都发。无论哪一样缺，都补齐另一份，
        // 否则 normalizeConfig 会以 `windows` 为准、把只改 `window` 的保存吞掉。
        if (patch.windows === undefined && Array.isArray(patch.window) && patch.window.length === 2) {
          patch.windows = [patch.window]
        }
        if (patch.window === undefined && Array.isArray(patch.windows) && patch.windows[0]) {
          patch.window = patch.windows[0]
        }
        /** @type {[string, unknown][]} */
        const ranges = [
          [fillSelf('{S}醒着的时间段', selfPronounFor(root)), patch.window],
          ['上网时段', patch.browse?.window],
          ['评论时段', patch.comment?.window],
        ]
        for (const [label, w] of ranges) {
          if (w === undefined || w === null) continue
          const problem = windowProblem(w)
          if (problem) return send(res, 400, { error: `${label}：${problem}` })
        }
        if (patch.windows !== undefined && patch.windows !== null) {
          const problem = windowsProblem(patch.windows)
          if (problem) return send(res, 400, { error: `${fillSelf('{S}醒着的时间段', selfPronounFor(root))}：${problem}` })
        }
        /** @type {string[]} */
        let droppedTools = []
        if (patch.tools && patch.tools.allow !== undefined) {
          if (strictTools) {
            const check = validateToolNames(patch.tools.allow, knownToolNames(ctx))
            if (!check.ok) {
              logLine('warn', ['/config 保存被工具名校验挡回：', `不存在的名字 ${check.unknown.join('、')}`], root)
              return send(res, 400, {
                error: `这些工具名不存在：${check.unknown.join('、')}`,
                unknown: check.unknown,
              })
            }
            patch.tools.allow = check.names
          } else {
            const clean = sanitizeToolNames(patch.tools.allow, knownToolNames(ctx))
            patch.tools.allow = clean.names
            droppedTools = clean.dropped
            if (droppedTools.length) {
              logLine('warn', [
                '/config 里的工具名在这台机器上不存在，已跳过：',
                droppedTools.join('、'),
                `保留 ${clean.names.length} 个`,
              ], root)
            }
          }
        }
        const before = await loadConfig(root).catch(() => null)
        // 「少了的那几个里，哪些是这台机器上真有的工具」。两处都要用（挡回判据、留账判据），
        // 所以先算一次：盘上留着的旧名字不算她的手，丢了不算收缩，也不该在日志里喊「少了」。
        const knownNow = knownToolNames(ctx)
        const knownNowSet = Array.isArray(knownNow) && knownNow.length ? new Set(knownNow.map(String)) : null
        // ---- 收缩保护（issue #191 第九节，2026-12-02）----
        // 判据只看**集合**，不看顺序、不看条数：提交的名单里少了盘上原有的任何一个名字，
        // 就算一次收缩。真子集（少了东西又没多出来）最典型——报告人两次事故都是这种形状。
        //
        // 两种情况不算收缩：
        //   · 少了的那几个**本来就不是这台机器上的工具**（盘上留着的旧名字、或是这次被
        //     sanitize 丢掉的坏名字）——丢的是一行废字，不是一只手。2026-10-31 的 issue #14
        //     那条用例要求这种提交必须能存进去，不能因此 409；
        //   · 提交的就是盘上那份（设置页自动保存每次整表回传，不能天天 409）。
        if (patch.tools && patch.tools.allow !== undefined && !allowShrink) {
          const prevAllow = (Array.isArray(before?.config?.tools?.allow) ? before.config.tools.allow : []).map(String)
          const nextList = patch.tools.allow.map(String)
          const nextSet = new Set(nextList)
          const droppedSet = new Set(droppedTools.map(String))
          const knownSet = knownNowSet
          const gone = prevAllow.filter((n) => !nextSet.has(n) && !droppedSet.has(n) && (!knownSet || knownSet.has(n)))
          if (gone.length) {
            logLine('error', [
              '白名单要收缩，已挡回（没有写盘、也没有换刀）：',
              `少了 ${gone.length} 项：${gone.join('、')}`,
              `${prevAllow.length} → ${nextList.length}`,
              '要真删，请带 allowShrink:"confirm" 再提交一次；设置页里亲手删名字会自动带上。',
            ], root)
            return send(res, 409, {
              error: `这次提交会把白名单从 ${prevAllow.length} 项缩到 ${nextList.length} 项（少了：${gone.join('、')}）。没有保存。确实要删，请带 allowShrink:"confirm" 再提交一次。`,
              shrinking: true,
              removed: gone,
              before: prevAllow.length,
              after: nextList.length,
            })
          }
        }
        const next = await updateConfig(patch, root)
        const beforeAllow = JSON.stringify(before?.config?.tools?.allow ?? [])
        const nextAllow = JSON.stringify(next?.tools?.allow ?? [])
        // 真的删掉了哪些（D3，issue #191 第九节）：带 confirm 放行的那一次也要留下
        // 一条**能事后查的**账。白名单缩水是「她突然少了半只手」这类事故的唯一线索，
        // 过去只记一条 info、而且只有总数——两天后翻日志看不出少了什么。
        let shrankFrom = 0
        let shrankGone = []
        {
          const prev = (Array.isArray(before?.config?.tools?.allow) ? before.config.tools.allow : []).map(String)
          const now = new Set((Array.isArray(next?.tools?.allow) ? next.tools.allow : []).map(String))
          shrankGone = prev.filter((n) => !now.has(n) && (!knownNowSet || knownNowSet.has(n)))
          if (shrankGone.length) shrankFrom = prev.length
        }
        let toolsLive = null
        if (beforeAllow !== nextAllow) {
          try {
            const r = /** @type {any} */ (refreshToolRestrict({ extra: next?.tools?.allow ?? [] }))
            toolsLive = { ok: r?.ok === true, deferred: r?.deferred?.length ?? 0 }
            const shrunk = shrankGone.length > 0
            const parts = shrunk
              ? [
                  '白名单被收缩（已按 confirm 放行）：',
                  `${shrankFrom} → ${(next?.tools?.allow ?? []).length}`,
                  `少了 ${shrankGone.join('、')}`,
                ]
              : ['tools.allow 已当场生效', `allow=${(next?.tools?.allow ?? []).join(',') || '(空)'}`]
            logLine(shrunk ? 'error' : 'info', [
              ...parts,
              `换刀=${r?.applied?.length ?? 0}`,
              r?.deferred?.length ? `延后=${r.deferred.length}` : '',
            ].filter(Boolean), root)
          } catch (err) {
            logLine('warn', ['白名单热更新没成（下次新建会话照样生效）：', String(/** @type {any} */ (err)?.message ?? err).slice(0, 200)], root)
          }
        }
        await refreshSelfDoc(root).catch(() => {})
        noteSpeakEnabled(speakOn(next))
        // 工具说明跟着「保留旧版」开关走：保存完就换文字，下一轮她读到的说明和盘上一致。
        noteKeepVersions(next?.works?.keepVersions !== false)
        const wasVisible = before?.config?.diary?.visible === true
        const nowVisible = next?.diary?.visible === true
        if (wasVisible !== nowVisible) {
          logLine('info', [
            'diary.visible',
            wasVisible ? 'on' : 'off',
            '->',
            nowVisible ? 'on' : 'off',
            `by=${Object.keys(patch).join(',')}`,
          ], root)
        }
        const beforePort = Number(before?.config?.bridge?.port) || 0
        const nextPort = Number(next?.bridge?.port) || 0
        if (beforePort !== nextPort) {
          try {
            syncBridgePort(nextPort, '设置页')
          } catch (err) {
            logLine('warn', ['桥接投递口热更新没成：', String(/** @type {any} */ (err)?.message ?? err).slice(0, 200)], root)
          }
        }
        try {
          const c = /** @type {any} */ (next ?? {})
          const on = (/** @type {unknown} */ v) => (v === true ? 'on' : 'off')
          logLine('info', [
            'config',
            `by=${Object.keys(patch).join(',')}`,
            `bili=${on(c.bili?.enabled)}`,
            `comment=${on(c.comment?.enabled)}`,
            `perDay=${Number(c.comment?.perDay) || 0}`,
            `reply=${on(c.comment?.replyToReplies)}`,
            `browse=${on(c.browse?.enabled)}`,
            `proactive=${on(c.proactive?.enabled)}`,
            `bridge=${Number(c.bridge?.port) || 0}`,
          ], root)
        } catch { /* 快照失败不影响保存 */ }
        return send(res, 200, { ok: true, config: next, droppedTools, toolsLive, bridge: bridgeUrl() })
      }
      send(res, 405, { error: 'method not allowed' })
    }],

    ['/tools', async (req, res) => {
      if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' })
      const known = knownToolNames(ctx)
      return send(res, 200, {
        ok: Boolean(known && known.length),
        known: known ?? [],
        ownLayer: ownLayerNames(),
        blocked: blockedTools(),
        herTools: herToolsNow(),
        herSceneTools: herSceneToolsNow(),
        ...toolsNowOf(),
      })
    }],

    ['/rules', async (req, res) => {
      if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' })
      const { events } = await readEvents(root).catch(() => ({ events: [] }))
      const { config } = await loadConfig(root)
      const model = deriveSelf(events, config)
      return send(res, 200, {
        layers: rulesByLayer(),
        status: ruleStatus(events, model, Date.now(), offerLimits(config)),
        history: offerHistory(events).slice(-20),
        pending: (() => {
          const p = pendingOffer(events, Date.now(), offerLimits(config))
          return p ? { id: p.id, rule: p.grant?.rule || '', why: p.text || '' } : null
        })(),
        offersOn: config?.rules?.offers !== false,
      })
    }],

    ['/decide', async (req, res) => {
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' })
      const raw = await readBody(req)
      let body
      try { body = JSON.parse(raw || '{}') } catch { return send(res, 400, { error: 'body 不是合法 JSON' }) }
      const verdict = body.verdict === 'approve' || body.verdict === 'reject' ? body.verdict : null
      if (!verdict) return send(res, 400, { error: 'verdict 只能是 approve 或 reject' })
      const { events } = await readEvents(root).catch(() => ({ events: [] }))
      const held = await loadConfig(root).catch(() => ({ config: null }))
      const p = pendingOffer(events, Date.now(), offerLimits(held.config ?? undefined))
      if (!p) return send(res, 409, { error: '现在没有待裁决的申请' })
      const r = await recordGrant(root, {
        offerId: p.id,
        rule: p.grant?.rule || '',
        verdict,
        reason: typeof body.reason === 'string' ? body.reason : '',
      })
      if (!r.ok) return send(res, 400, { error: r.error })
      return send(res, 200, { ok: true, verdict })
    }],
  ]
}
