/**
 * 旧房检索：一句话找出它在哪几间旧房出现过，再按房间继续翻。
 *
 * 为什么单独一页签分片：设置页的「对话原文」已经有导入/导出/还原/自检，
 * 再并排一张房间表 + 搜索框会臃肿；这里只在点「旧房检索」时展开，
 * 设置页本身只多一颗按钮。（2026-12-09，用户 m03783）
 *
 * 房间名只在档案侧用（archive/rooms.json），不改宿主会话标题；搜到的行
 * 带房间 id，用户可以把 id 或名字告诉大肥鱼，让她用 her_archive 的
 * room / sessionId 继续翻。
 *
 * 状态属于 FishSection 里的 archivePanel；这里只收 panel/setPanel 参数，
 * 不引用组件内的局部变量（分片在模块顶层求值，拿不到 FishSection 的作用域）。
 */

// 搜索会同时有多个在飞（输入框回车不受 busy 限制）；只让最后一次响应落地，
// 否则慢的旧响应会把新结果盖掉。（2026-12-09，审计）
let archiveRoomSearchSeq = 0

function setArchiveRoom(setPanel, patch) {
  setPanel((p) => ({ ...p, ...patch }))
}

async function toggleRoomSearch(panel, setPanel) {
  if (panel.roomsOpen) {
    setArchiveRoom(setPanel, { roomsOpen: false })
    return
  }
  setArchiveRoom(setPanel, { roomsOpen: true, roomMsg: '' })
  // [] 也是 truthy：空过一次后收起再展开也要重拉，否则新导入的房永远不出现。
  if (!panel.roomTable?.length) await loadArchiveRooms(setPanel)
}

async function loadArchiveRooms(setPanel) {
  try {
    const r = await jget('/archive/rooms')
    setArchiveRoom(setPanel, {
      roomTable: Array.isArray(r?.rooms) ? r.rooms : [],
      roomEnabled: r?.enabled === true,
      roomFrames: Number(r?.frames) || 0,
    })
  } catch (e) {
    setArchiveRoom(setPanel, { roomMsg: `读取房间失败：${String(e?.message || e)}` })
  }
}

async function searchArchiveRooms(panel, setPanel) {
  const q = String(panel.roomQ || '').trim()
  const seq = ++archiveRoomSearchSeq
  setArchiveRoom(setPanel, { roomBusy: true, roomMsg: '', roomDrill: null })
  try {
    const r = await jget(`/archive/search?q=${encodeURIComponent(q)}&limit=30`)
    if (seq !== archiveRoomSearchSeq) return
    setArchiveRoom(setPanel, {
      roomBusy: false,
      roomRows: Array.isArray(r?.rows) ? r.rows : [],
      roomCounts: r?.roomCounts || {},
      roomHit: q,
      roomMsg: r?.ok === false ? String(r?.error || '搜索失败') : '',
    })
  } catch (e) {
    if (seq !== archiveRoomSearchSeq) return
    // 失败时别把上一次的结果留在下面：输入框已经是新词，旧行看起来像新结果。
    setArchiveRoom(setPanel, { roomBusy: false, roomRows: null, roomCounts: {}, roomHit: '', roomMsg: `搜索失败：${String(e?.message || e)}` })
  }
}

async function drillArchiveRoom(panel, setPanel, sessionId, offset = 0) {
  if (!sessionId) return
  setArchiveRoom(setPanel, { roomBusy: true, roomMsg: '' })
  try {
    const r = await jget(`/archive/search?q=${encodeURIComponent(panel.roomHit || '')}&sessionId=${encodeURIComponent(sessionId)}&limit=20&offset=${offset}`)
    setArchiveRoom(setPanel, {
      roomBusy: false,
      roomDrill: {
        sessionId,
        rows: Array.isArray(r?.rows) ? r.rows : [],
        total: Number(r?.total) || 0,
        offset: Number(r?.offset) || offset,
      },
    })
  } catch (e) {
    setArchiveRoom(setPanel, { roomBusy: false, roomMsg: `继续翻失败：${String(e?.message || e)}` })
  }
}

async function renameArchiveRoom(panel, setPanel, sessionId, name) {
  setArchiveRoom(setPanel, { roomBusy: true, roomMsg: '' })
  try {
    const r = await jpost('/archive/room-name', { sessionId, name: String(name || '') })
    if (!r?.ok) throw new Error(r?.error || '改名失败')
    setPanel((p) => {
      const drafts = { ...(p.roomDrafts || {}) }
      delete drafts[sessionId]
      return { ...p, roomBusy: false, roomDrafts: drafts }
    })
    await loadArchiveRooms(setPanel)
    // 重搜会清空提示：先搜完再把“改名成功”放回去；搜索失败时保留失败提示。
    if (panel.roomRows) await searchArchiveRooms(panel, setPanel)
    setPanel((p) => ({
      ...p,
      roomMsg: p.roomMsg?.startsWith('搜索失败') ? p.roomMsg : '名字改好了；检索结果和房间表都会用这个名。',
    }))
  } catch (e) {
    setArchiveRoom(setPanel, { roomBusy: false, roomMsg: `改名失败：${String(e?.message || e)}` })
  }
}

function archiveRoomTime(ts) {
  const n = Number(ts) || 0
  if (!n) return '时间不明'
  const d = new Date(n)
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function ArchiveRoomRow({ room, busy, draft, onDraft, onRename }) {
  return h('div', { style: { padding: '6px 0', borderTop: '0.5px solid var(--dsw-alias-border-l2)' } },
    h('div', { className: 'row', style: { gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
      h('span', { style: { fontWeight: 500 } }, room.name || '未命名'),
      h('span', { className: 'hint' }, `${Number(room.frames) || 0} 条 · ${archiveRoomTime(room.lastAt)}`),
      h('code', { className: 'hint', style: { fontSize: '10px', wordBreak: 'break-all' }, title: '房间 id，可以直接告诉大肥鱼' }, room.sessionId)),
    h('div', { className: 'row', style: { gap: '6px', marginTop: '4px' } },
      h('input', { value: draft ?? String(room.name || ''), placeholder: S('给这间旧房起个名字（清空=自动名）'), onInput: (e) => onDraft(room.sessionId, e.target.value), style: { flex: '1', minWidth: '0' } }),
      h('button', { className: 'ghost', disabled: busy, onClick: () => onRename(room.sessionId, draft ?? String(room.name || '')) }, S('改名'))))
}

function ArchiveRoomGroup({ item, drill, busy, onDrill }) {
  const sid = item.sessionId
  const total = Number(item.total) || 0
  // 展开后只摆展开的这一页，别把上面已经摆过的 2 条再摆一遍；
  // offset 从服务端回执取，继续翻时接着往后，不再固定 offset=0。
  const rows = drill ? drill.rows : item.rows
  const offset = drill ? (Number(drill.offset) || 0) : 0
  const shown = offset + rows.length
  return h('div', { style: { margin: '8px 0', padding: '8px', background: 'rgba(127,127,127,.08)', borderRadius: '6px' } },
    h('div', { className: 'row', style: { gap: '8px', alignItems: 'baseline', flexWrap: 'wrap' } },
      h('span', { style: { fontWeight: 600 } }, item.name || '未命名旧房'),
      h('span', { className: 'hint' }, `${total} 条命中`),
      h('code', { className: 'hint', style: { fontSize: '10px', wordBreak: 'break-all' }, title: '房间 id' }, sid)),
    drill
      ? h('p', { className: 'hint' }, S(`这间房共 ${drill.total} 条；已看 ${shown} 条。`))
      : null,
    ...rows.map((r, i) => h('p', { key: r.id || i, className: 'hint', style: { margin: '4px 0' } },
      `${archiveRoomTime(r.ts)} ｜ ${r.excerpt || ''}`)),
    total > shown
      ? h('button', { className: 'ghost', disabled: busy, onClick: () => onDrill(sid, shown) }, S(`这间房还有 ${total - shown} 条`))
      : null)
}

function ArchiveRoomResults({ rows, counts, drill, busy, onDrill }) {
  if (!rows) return null
  if (!rows.length) return h('p', { className: 'hint' }, S('没搜到；换一个更具体的词，或者先确认旧会话已经导入。'))
  const groups = new Map()
  for (const r of rows) {
    const sid = String(r.sessionId || '')
    if (!sid) continue
    const g = groups.get(sid) || { sessionId: sid, name: r.room || '', rows: [] }
    if (g.rows.length < 2) g.rows.push(r)
    groups.set(sid, g)
  }
  return h('div', { style: { maxHeight: '320px', overflow: 'auto' } },
    ...[...groups.values()].map((g) => h(ArchiveRoomGroup, {
      key: g.sessionId,
      item: { ...g, total: Number(counts?.[g.sessionId]) || g.rows.length },
      drill: drill?.sessionId === g.sessionId ? drill : null,
      busy,
      onDrill,
    })))
}

async function clearArchiveData(panel, setPanel) {
  if (!panel.clearArmed) {
    setArchiveRoom(setPanel, { clearArmed: true, clearMsg: '' })
    return
  }
  setArchiveRoom(setPanel, { clearArmed: false, clearBusy: true, clearMsg: '' })
  try {
    const r = await jpost('/archive/clear', {})
    if (!r?.ok) throw new Error(r?.error || '清空失败')
    await loadArchiveRooms(setPanel)
    try {
      const usage = await jget('/archive/usage')
      setPanel((p) => ({ ...p, usage }))
    } catch { /* 占用读不到不影响清空结果 */ }
    setArchiveRoom(setPanel, {
      clearBusy: false,
      roomRows: null, roomCounts: {}, roomHit: '', roomDrill: null,
      roomMsg: `档案库已清空：删了 ${Number(r.frames) || 0} 帧、${Number(r.sessions) || 0} 间房。现在可以重新导入。`,
    })
  } catch (e) {
    setArchiveRoom(setPanel, { clearBusy: false, clearMsg: `清空失败：${String(e?.message || e)}` })
  }
}

/** 只在「原文来源=只用 trillion」且已经选定的时候收起本机档案入口；待选状态仍保留，免得用户没法切回本地。 */
function archiveRemoteOnly(panel) {
  const p = panel?.usage?.provider
  return p?.id === 'trillion' && !p?.needsChoice
}

function archiveProviderHint(panel) {
  if (archiveRemoteOnly(panel)) {
    return h('p', { className: 'hint', style: { margin: '4px 0 0' } },
      S('现在只读 trillion。导入、还原、清空已收起，因为它们只动本机 archive/，不会出现在 her_archive 结果里；切回「只用本地」或「两个都存」再操作本机档案。'))
  }
  if (panel?.usage?.provider?.duplicate) {
    return h('p', { className: 'hint', style: { margin: '4px 0 0' } },
      S('两个都存：本地继续记一份，trillion 自己也有一份。her_archive 仍只查本地，不合并两边结果；要查 trillion 的账本，把原文来源切到「只用 trillion」。'))
  }
  if (panel?.usage?.provider?.id !== 'trillion') return null
  return h('p', { className: 'hint', style: { margin: '4px 0 0' } },
    S('现在只读 trillion。下面「导入旧会话 / 还原 / 清空」动的是本机 archive/，不会出现在 her_archive 结果里；要翻本机旧档案，先切回「只用本地」。'))
}

function archiveClearView(panel, setPanel) {
  return h('div', { style: { margin: '2px 0 8px' } },
    panel.clearArmed
      ? h('div', { style: { padding: '8px 10px', border: '1px solid rgba(176,52,42,.35)', borderRadius: '6px', background: 'rgba(176,52,42,.06)' } },
          h('p', { className: 'hint', style: { margin: '0 0 6px', color: '#8a2b22' } },
            S('确认清空？会删掉档案里的全部原文帧、房间名、导入批次和跳过记录；设置和实时对话不动。清空后不能恢复，旧房要重新导入。')),
          h('div', { className: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
            h('button', { className: 'ghost', disabled: panel.clearBusy, onClick: () => setArchiveRoom(setPanel, { clearArmed: false, clearMsg: '' }) }, S('取消')),
            h('button', {
              disabled: panel.clearBusy,
              style: { color: '#fff', background: '#b0342a', borderColor: '#b0342a' },
              onClick: () => clearArchiveData(panel, setPanel),
            }, S(panel.clearBusy ? '正在清空…' : '确认清空'))))
      : h('div', { className: 'row', style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
          h('button', {
            className: 'ghost',
            style: { color: '#b0342a' },
            disabled: panel.clearBusy,
            onClick: () => clearArchiveData(panel, setPanel),
          }, S('清空档案库')),
          h('span', { className: 'hint' }, S('删掉全部原文和导入记录，保留设置；不能恢复。'))),
    panel.clearMsg ? h('p', { className: 'hint', style: { margin: '6px 0 0', color: '#8a2b22' } }, panel.clearMsg) : null)
}

function archiveRoomPanelView(panel, setPanel) {
  if (!panel.roomsOpen) return null
  const drill = panel.roomDrill || null
  return h('div', { style: { margin: '6px 0', padding: '8px', background: 'rgba(127,127,127,.06)', borderRadius: '6px' } },
    h('p', { className: 'hint', style: { margin: '0 0 6px' } },
      S('搜一句话，看看它出现在哪几间旧房。房间名只用在档案里，不动宿主会话标题；搜到后可以把房间名或 id 告诉大肥鱼，让她按这间房继续翻。')),
    h('div', { className: 'row', style: { gap: '6px', marginBottom: '6px' } },
      h('input', {
        placeholder: S('搜一句话（你说过或她说过）'),
        value: panel.roomQ || '',
        onInput: (e) => setArchiveRoom(setPanel, { roomQ: e.target.value }),
        onKeyDown: (e) => { if (e.key === 'Enter') searchArchiveRooms(panel, setPanel) },
        style: { flex: '1', minWidth: '0' },
      }),
      h('button', { className: 'ghost', disabled: panel.roomBusy, onClick: () => searchArchiveRooms(panel, setPanel) }, S('搜索'))),
    panel.roomMsg ? h('p', { className: 'hint', style: { margin: '4px 0' } }, panel.roomMsg) : null,
    h(ArchiveRoomResults, {
      rows: panel.roomRows,
      counts: panel.roomCounts,
      drill,
      busy: panel.roomBusy,
      onDrill: (sid, offset) => drillArchiveRoom(panel, setPanel, sid, offset),
    }),
    h('p', { className: 'hint', style: { margin: '10px 0 4px' } }, S('房间表（改完名字，检索结果和房间表都用新名字）')),
    h('div', { style: { maxHeight: '240px', overflow: 'auto' } },
      ...(panel.roomTable?.length
        ? panel.roomTable.map((room) => h(ArchiveRoomRow, {
            key: room.sessionId, room, busy: panel.roomBusy,
            draft: panel.roomDrafts?.[room.sessionId],
            onDraft: (sid, val) => setPanel((p) => ({ ...p, roomDrafts: { ...(p.roomDrafts || {}), [sid]: val } })),
            onRename: (sid, name) => renameArchiveRoom(panel, setPanel, sid, name),
          }))
        : [h('p', { className: 'hint', style: { margin: '2px 0' } },
            S(panel.roomEnabled === false
              ? '档案现在关着。设置里打开「记下对话原文」后，从这一轮起才会开始记，不补以前的对话。'
              : panel.roomFrames === 0
                ? '档案开着，但还没有记过一轮；从这一轮起才会开始记，不补以前的对话。要看旧会话得先导入。'
                : '还没有任何旧房；可能是还没导入旧会话。'))]
      )))
}
