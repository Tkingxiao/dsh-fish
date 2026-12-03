# 检索回归与诊断工具

只读的检索回归工具。不改 `events.jsonl`，不调用模型；用来验收时间意图与后续排序改动。

## 运行方式

```bash
# 冻结夹具：题目、事件、时间都在 JSON 里，结果可复现
node tools/recall-bench.mjs

# 对当前 ~/.dsh-fish 的真实事件跑（观察漂移，不当 CI 门槛）
node tools/recall-bench.mjs --live

# 机器可读
node tools/recall-bench.mjs --json

# 逐题打印前 5 条
node tools/recall-bench.mjs --verbose
```

换一个数据目录：

```bash
node tools/recall-bench.mjs --live --root "C:\Users\你\.dsh-fish"
```

## 题库

| 文件 | 用途 | 是否随实际数据变化 |
| --- | --- | --- |
| `recall-cases.json` | 冻结夹具，19 条事件、32 道题 | 不会 |
| `recall-cases-100.json` | 诊断卷：引用原卷 32 题 + 111 条新事件 68 题，共 100 题 | 不会 |
| `recall-cases-100.freeze.json` | 100 题的字节指纹，用于核对夹具完整性 | 不会 |
| `recall-live-cases.json` | 当前真实事件里挑的 13 道题 | 会 |
| `recall-cases-user.json` | 本地场景集：16 条合成事件、21 道题，覆盖长文小节、时间行、同名人物、判断与原话、改口、作品名和标识符 | 不会 |

`recall-cases-100.json` 通过 `extends` 引用原有 32 题，保留其题目、事件和判据。新增 68 题后，完整诊断集按场景簇分为开发集 70 题、保留集 30 题，同一场景簇不跨集合。题目由作者编写，不属于第三方盲测。

这些检索评估均需手动运行，不进入 `node --test` 或 CI：默认执行 32 题，`--cases tools/recall-cases-100.json` 执行诊断集，`--cases tools/recall-cases-user.json` 执行本地场景集，`--live` 对实际事件执行 13 题。`test/recall-evidence.test.mjs` 仅核对诊断集的题数、分组和场景簇边界，不评估检索分数。

冻结夹具包含六类场景：

- **正题**：已有相关证据，应返回预期条目。
- **负题**：缺少相关证据，应返回空结果。
- **时间**：识别最近、上次、最早和相对日期等时间意图。
- **归属**：区分说话人，避免群友原话覆盖目标人物的证据。
- **改口**：存在 `revise` 后，结果需呈现修订关系。
- **噪声**：排除时区注入等系统文本。

## 指标

- **R@5**：期望条目出现在前 5 条的比例。
- **MRR@5**：第一条命中的排名倒数。
- **首条命中**：明确要求「第一条就是它」的题，实际第一条对不对。
- **假命中**：负题或噪声题返回了任何不该返回的条目。

## 历史基线：2026-12-01

以下为当日测量记录，未随后续实现重新计算。

冻结夹具：

- 32 题；R@5 100%（23/23），MRR@5 0.97
- 首条命中 11/12
- 负题与噪声题 9/9 无误返回
- 失败 1 题：群友的话被最近的闲话压过（A01，归属权重未做）

真实事件（1747 条）：

- 13 题；10 道正题全部在前 5，MRR@5 0.83
- 负题 2/2、噪声 1/1 无误返回

## 100 题成对对照（改检索前后手动跑）

`recall-eval.mjs` 计算指标，`recall-compare.mjs` 对官方基线检出和候选检出执行相同夹具，比较检索排名：

```bash
# 建一个官方基线检出（只用一次）
git worktree add --detach ../fish-official-9fcee9a 9fcee9a0793b97c8aa2a5f997af8bf3d5211a91a

# 跑对照：--baseline 指官方检出，候选默认就是本仓库
node tools/recall-compare.mjs --baseline ../fish-official-9fcee9a

# 只看开发集 / 只看原卷 32 题 / 加耗时对照 / 机器可读
node tools/recall-compare.mjs --baseline ../fish-official-9fcee9a --split development
node tools/recall-compare.mjs --baseline ../fish-official-9fcee9a --split original
node tools/recall-compare.mjs --baseline ../fish-official-9fcee9a --perf
node tools/recall-compare.mjs --baseline ../fish-official-9fcee9a --json
```

`--baseline` 的 `lib/recall.js` 必须匹配 `recall-cases-100.freeze.json` 的固定字节指纹。候选指纹包含 `lib/recall-query.js`；兼容旧检出，缺失时记录为 `null`。`--seal` 可将候选源码指纹写入封存文件，后续检查据此识别改动；未封存也可运行，输出会标明状态。

指标：

- **Hit@5**：期望条目是否进前 5。
- **MRR@5**：第一条相关证据的名次倒数；整体通过数一样时，这个值可能不同，两个都要看。
- **严格通过**：正题要「全中 + 首条对 + 没假命中」；负题只要「一条都不返回」。

## 口径

- **诊断用途**：100 题工具不因检索分数失败而返回非零退出码，不作为 CI 阈值。评审应结合指标与失败场景判断。
- **1.1.7 只落地最小时间意图**：时间词先解析成窗口/方向，再从查询词里摘掉；A1 同义表、A2 trigram、A3 topic 权重、A4 绝对门槛、B1 复现回声都仍未做。
- **时间顺序优先**：没有关键词时走时间线，不打分；带关键词时按相关度，同分才看新旧。不要把「最近」做成 topic 权重。
- **不写侧账**：工具只读；「被翻到几次」不记账，避免把检索变成复习。
- **退出码**：32 题的 `recall-bench.mjs` 同样不以检索分数决定退出码。

## 本地场景集（`recall-cases-user.json`）

PR #195 的夹具以手工艺题材比较排序公式。本地场景集依据实际事件记录的结构构造合成数据，补充插件使用场景。

```bash
node tools/recall-bench.mjs --cases tools/recall-cases-user.json --verbose
```

21 道题分七类：正题 9、归属 4、改口 1、标识符 2、时间 1、负题 2、噪声 2。该集合独立维护，不扩展或合并诊断集，以保持后者的固定题数和指纹。

1.1.8 阶段记录：R@5 17/17，MRR@5 0.94，首条命中 2/2，负题与噪声题无误返回。本节整理未重跑该基准。

修改排序时，优先检查以下 1.1.8 回归场景：

- `U05`「小周说过熬夜」：原话要排在她自己那条判断前面，但两条都得留着。
- `U21` 用 `qq:5011` 点名：同名另一个人（`qq:5077`）的原话不能压过本人。
- `U16`「Browser time zone」：时区注入的系统文本一条都不该返回。

## 未采用的 BM25 方案

PR #195 的后续方案包含 BM25 打分、MMR 去重和 gzip 统计头。评估后未合并，相关实验文件不纳入仓库或 npm 包。

原评估的 200 题中，规则版通过率为 88%；BM25 增加 1 题，继续加入 MMR 后累计增加 6 题，即 3 个百分点。该记录给出的采样误差为 ±6.9 个百分点，未提供足以确认收益的独立验证。同时，话题查询中位耗时从 27.6ms 升至 59.3ms，显式说话人与话题组合查询从 6.5ms 升至 38.5ms。以上为当时评估记录，后续采用前需重新验证。

## 行为声明报表（issue #190）

该只读报表供维护和部署人员使用。按日期列出 `events.jsonl` 的 `claim:` 记录，附带 `refs` 指向的原话、当时匹配到的行为及阅读证据，并汇总统计。

```bash
node tools/claim-report.mjs
node tools/claim-report.mjs --root "C:\Users\你\.dsh-fish" --since 2026-12-02
```

`claim:` 属于 `meta`，不进入模型召回。`lib/recall.js` 仅对 `use:`、`seen:`、`mat:`、`did:` 等明确支持的记录开放对应路径。报表不应成为模型自行审查行为声明的入口；调整边界前需复核 issue #190 的设计讨论。
