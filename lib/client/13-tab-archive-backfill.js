/**
 * 补当前这间房：把开档案之前、当前会话里还没进档案的轮次补一次。
 *
 * 为什么单独一页签分片：08 分片已经贴着 1000 行上限，这组逻辑又只在
 * 「对话原文」里用；抽出来以后 08 只留三处调用点。（2026-12-10，用户 m10251）
 *
 * 这些函数在模块作用域，拿不到 FishSection 里的 setAP/loadArchiveUsage；
 * 所以统一收 panel/setPanel，需要刷新占用就自己再取一次 /archive/usage。
 */

function archiveBackfillSet(setPanel, patch) {
  setPanel((p) => ({ ...p, ...patch }))
}

async function previewBackfillCurrent(panel, setPanel) {
  archiveBackfillSet(setPanel, { busy: true, msg: '正在数这间房还有多少轮没进档案…', backfillPreview: null })
  try {
    const r = await jpost('/archive/backfill-current', { dryRun: true })
    if (!r?.ok) {
      archiveBackfillSet(setPanel, { busy: false, msg: String(r?.error || '数不出来'), backfillPreview: null })
      return
    }
    const pending = Number(r.pending) || 0
    if (!pending) {
      archiveBackfillSet(setPanel, {
        busy: false,
        backfillPreview: null,
        msg: r.skipped ? '这间房已经补过了，或者旧帧没有宿主轮次可对齐，先不补。' : '这间房已经都在档案里了，没有要补的。',
      })
      return
    }
    archiveBackfillSet(setPanel, { busy: false, backfillPreview: r, msg: '' })
  } catch (e) {
    archiveBackfillSet(setPanel, { busy: false, msg: `数不出来：${String(e?.message || e)}`, backfillPreview: null })
  }
}

async function commitBackfillCurrent(panel, setPanel) {
  const n = Number(panel.backfillPreview?.pending) || 0
  if (!n) return
  archiveBackfillSet(setPanel, { busy: true, msg: `正在补当前这间房（${n} 轮）…` })
  try {
    const r = await jpost('/archive/backfill-current', { dryRun: false })
    if (r?.ok) {
      archiveBackfillSet(setPanel, { busy: false, backfillPreview: null, msg: `补好了：${Number(r.imported) || 0} 轮进档案。` })
      jget('/archive/usage').then((usage) => archiveBackfillSet(setPanel, { usage })).catch(() => {})
    } else {
      archiveBackfillSet(setPanel, { busy: false, msg: String(r?.error || '没补成') })
    }
  } catch (e) {
    archiveBackfillSet(setPanel, { busy: false, msg: `补写失败：${String(e?.message || e)}` })
  }
}

function cancelBackfillCurrent(setPanel) {
  archiveBackfillSet(setPanel, { backfillPreview: null, msg: '' })
}

function archiveBackfillToggle(panel, setPanel, onChange, ToggleWidget) {
  return ToggleWidget({
    label: S('打开档案时自动补当前这间房'),
    on: panel.backfillAuto === true,
    onChange: (v) => {
      archiveBackfillSet(setPanel, { backfillAuto: v })
      onChange(v)
    },
    hint: S('默认关。打开后，从关到开的那一刻把当前这间房之前没进档案的轮次补一次；只补当前房，群房仍按「群聊房也存原文」拦。之后的新对话会正常逐轮记。当前这间房你直接看上下文；换过房、上下文被压缩、或想翻别的房，再用 her_archive。'),
  })
}

function archiveBackfillButton(panel, setPanel, enabled) {
  return h('button', {
    className: 'ghost',
    disabled: panel.busy || !enabled,
    onClick: () => previewBackfillCurrent(panel, setPanel),
  }, S('补当前这间房'))
}

function archiveBackfillPreviewView(panel, setPanel) {
  if (!panel.backfillPreview) return null
  return h('div', { style: { margin: '6px 0', padding: '8px', background: 'rgba(127,127,127,.08)', borderRadius: '6px' } },
    h('p', { className: 'hint', style: { margin: '0 0 4px' } },
      `这间房还有 ${Number(panel.backfillPreview.pending) || 0} 轮没进档案（共 ${Number(panel.backfillPreview.total) || 0} 轮，已进 ${Number(panel.backfillPreview.skipped) || 0} 轮）。只补这一间，已经进过的不会重复。`),
    h('div', { className: 'row', style: { gap: '8px' } },
      h('button', { disabled: panel.busy, onClick: () => commitBackfillCurrent(panel, setPanel) }, S('确认补进来')),
      h('button', { className: 'ghost', disabled: panel.busy, onClick: () => cancelBackfillCurrent(setPanel) }, S('先不补'))))
}
