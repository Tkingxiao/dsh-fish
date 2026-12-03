# 检索考卷（C1）

只读的检索回归工具。不改 `events.jsonl`，不调用模型；用来验收时间意图与后续排序改动。

## 跑法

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

| 文件 | 用途 | 会随她生长变化吗 |
| --- | --- | --- |
| `recall-cases.json` | 冻结夹具，19 条事件、32 道题 | 不会 |
| `recall-cases-100.json` | 诊断卷：引用原卷 32 题 + 111 条新事件 68 题，共 100 题 | 不会 |
| `recall-cases-100.freeze.json` | 100 题的字节指纹（防题目被悄悄改） | 不会 |
| `recall-live-cases.json` | 当前真实事件里挑的 13 道题 | 会 |

`recall-cases-100.json` 通过 `extends` 引用原卷，原卷题目、事件、判据一个字都没动；新增 68 题按场景簇切成开发集 70 题 / 保留集 30 题，同一场景簇不跨集合。题由作者自己写，**不是第三方盲测**。

冻结夹具里五类：

- **正题**：有这句话，应该翻得到。
- **负题**：没这件事，应该一条都不返回。
- **时间**：带「最近 / 上次 / 最早 / 几天前」的时间意图，期望近期或那段时间的条目在前。
- **归属**：同一句话是谁说的；群友的话不能压过她自己的话。
- **改口**：旧说法被 `revise` 改过之后，不能只翻到旧的那条。
- **噪声**：时区注入这类系统文本，不该被当成她记得的事。

## 指标

- **R@5**：期望条目出现在前 5 条的比例。
- **MRR@5**：第一条命中的排名倒数。
- **首条命中**：明确要求「第一条就是它」的题，实际第一条对不对。
- **假命中**：负题或噪声题返回了任何不该返回的条目。

## 2026-12-01 基线

冻结夹具：

- 32 题；R@5 100%（23/23），MRR@5 0.97
- 首条命中 11/12
- 负题/噪声 9/9 干净
- 失败 1 题：群友的话被最近的闲话压过（A01，归属权重未做）

真实事件（1747 条）：

- 13 题；10 道正题全部在前 5，MRR@5 0.83
- 负题 2/2 干净；噪声 1/1 干净

## 100 题成对对照（改检索前后手动跑）

`recall-eval.mjs` 只算分、`recall-compare.mjs` 把同一份考卷同时喂给「官方检出」和「当前检出」，只比排名：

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

`--baseline` 必须逐字节等于 `recall-cases-100.freeze.json` 里钉死的官方 `lib/recall.js`，防止拿改过的自己当基线。候选侧没有 `lib/recall-query.js` 也能跑（本仓库没有这个模块，按「缺失」处理）。`--seal` 是可选的「我先承诺不改候选」动作，没封存也照跑，输出里会说明。

指标：

- **Hit@5**：期望条目是否进前 5。
- **MRR@5**：第一条相关证据的名次倒数；整体通过数一样时，这个值可能不同，两个都要看。
- **严格通过**：正题要「全中 + 首条对 + 没假命中」；负题只要「一条都不返回」。

## 口径

- **这是诊断卷，不是阈值**：100 题工具默认退出码 0，失败题是给人看的证据，**不进 `node --test`、不接 CI 必过门**。要看的是每次跑出来的数字和失败题，不是拿它卡提交。
- **1.1.7 只落地最小时间意图**：时间词先解析成窗口/方向，再从查询词里摘掉；A1 同义表、A2 trigram、A3 topic 权重、A4 绝对门槛、B1 复现回声都仍未做。
- **时间顺序优先**：没有关键词时走时间线，不打分；带关键词时按相关度，同分才看新旧。不要把「最近」做成 topic 权重。
- **不写侧账**：工具只读；「被翻到几次」不记账，避免把检索变成复习。
- **失败是数据，不是红灯**：32 题的 `recall-bench.mjs` 同样默认退出码 0，不当 CI 门槛。
