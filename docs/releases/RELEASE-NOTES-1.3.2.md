[← 全部版本](https://github.com/mochi-fish/dsh-fish/blob/main/docs/releases/README.md)

# 1.3.2 · 受众隔离封口、记忆演进校准与独立检索抗劫持

2026-12-10

这一版在 `1.3.1` 基础上集中修了单会话外客写盘隔离、判断确认与立场去重归因，并把便条接续、指代召回与原文-判断互参做成零外挂依赖的独立可用能力。

---

## 受众与生命体征隔离（P0）

- `growth_commit` 同时检查 `channels.json`、`sceneOf(root, sessionId)` 与 `audienceVerdict`：单会话群聊轮落 `scene: 'group'`，非主人/外客私聊轮落 `scene: 'private'` 与 `guest: true`，且两者均不写入 `seen:`，防止冷落检测被群聊或外客误清零。

## 记忆演进与立场归因修正（P2）

- **`revise` `verdict: 'confirmed'`**：不再把原判断标成 `refined` 或另推新句顶掉它；只叠高目标判断的检验次数与已检验标记，保持原判断 `active`，回执标明「原话照旧站着」，确认事件留在事件流供 `her_recall` 翻阅。
- **`her_stance` 去重计数**：活跃成员与其影子（`refined` 旧句）不再重复叠加 `verified`（每条分支取 `Math.max(m.verified, ...shadows)` 后跨成员求和）；真实 `deriveSelf` 产物按 `mentionHitIds` 去重统计提起次数，同时保留对合成测试夹具的兼容。
- **人物与便条脉络**：`people.js` 的 `changedFrom` 优先按 `c.supersededBy === j.id` 精确匹配旧句，缺少该字段的旧数据才退回时间序；`her_note` 引导换计划或改约时优先用 `done/drop + supersededBy` 接续，14 天未动且至少提过 2 次的便条自动进入 `dormant` 静默，并校验 `supersededBy` 目标合法性。

## 独立检索与提示抗劫持升级

- **`cue.js` 输入清洗与指代唤醒**：打分前先剥掉代码块、URL 与多行 `>` 引用，防止长粘贴劫持联想；词面未命中但出现明确指代前情词（`ANAPHORA_CUE_RE`）且不在群聊/外客轮时，最多带出 1 条最近未静默的 `open` 便条或 `model.beliefs[0]` 活跃锚。
- **原文与判断互参**：本机 `her_archive` 主人非群聊按词检索末尾追加最多 3 行 `关联便条与当前判断：`，`her_recall` 便条命中显示 `→ 已接续至 <supersededBy>`；`foldedRecallNote` 补齐独立 `her_archive` 指引，并在各检索分支明确「旧摘要或旧印象若与带日子的原话对不上，以原话和最新情况为准」。
- **结构化输出与远端兼容**：`growth_commit`、`her_recall`、`her_note`、`her_people`、`her_stance` 补齐 `items` 结构化输出；`her_archive` 远端 `trillion` 通路补齐敏感信息脱敏、`tooBroad` 提示与折叠摘要过滤；宿主上存在 `context_search` / `context_query` / `context_aggregate` 时自动放行进工具面而不污染 `HER_TOOLS`。

## 宿主适配与收尾（合入 `main`）

- 集中宿主适配层至 `lib/host-compat/`，修复 `her_say` 注销句柄与无 WebServer 时的监听清理，新增 [宿主适配与接线](https://github.com/mochi-fish/dsh-fish/blob/main/docs/宿主适配与接线.md)。

## 验证

- `node --test`：4262 条全绿（305 个测试文件）。
- `doc-check`、`pack-check`、`build-client --check`、`build-map-html --check` 全过。

## 升级

```bash
dsh plugin --profile desktop add "@ssamurias/dsh-fish@1.3.2"
```

桌面版用 `--profile desktop`，网页版换成 `--profile web`；装之前先关应用。没有配置迁移，数据仍在 `~/.dsh-fish/`。
