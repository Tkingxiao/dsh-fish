# 变更摘要

这里保留近期面向使用者的摘要。逐版说明见 [发布记录索引](https://github.com/mochi-fish/dsh-fish/blob/main/docs/releases/README.md)，完整历史与迁移细节见 [历史变更记录](https://github.com/mochi-fish/dsh-fish/blob/main/docs/releases/CHANGELOG.md)。

## 未发布

- 检索：显式说话人按来源约束，标识符按完整边界匹配；模糊时间窗口内没有查询命中时允许回退，保留现有排序公式。
- 历史查询：底层增加可选 `asOf` 截断；默认 `her_recall` 尚未启用，不改变现有 `now` 的含义。
- 评测：保留原 32 题，扩展为 100 题合成诊断集，提供固定官方基线的成对对照、场景划分和冻结校验。方法与限制见 [评测说明](https://github.com/mochi-fish/dsh-fish/blob/main/tools/README.md)。
- 文档：逐版发布说明与完整历史归入 `docs/releases/`，新增文档入口，根目录改为简约摘要；同步引用和 npm 打包检查。

## 1.1.7 · 2026-12-02

- 桥接私聊可按 `bridge.ownerIds` 区分本人和外客；修复经桥改称呼、日常句误识别及旧称呼脱敏。
- 记忆星图修正来源归属和名称；工具白名单增加收缩保护与按族补齐。
- 减少设置页重复计算和写盘，重开一局后立即刷新数据。
- [完整说明与升级方式](https://github.com/mochi-fish/dsh-fish/blob/main/docs/releases/RELEASE-NOTES-1.1.7.md)。

## 1.1.6 · 2026-12-01

- 增加「想成为什么样」的记录，遇事时可对照规矩与立场；检索支持最小时间意图。
- 支持多段作息、按天分块的视频列表与窄屏布局，修正重开一局和设置页重复派生。
- [完整说明与升级方式](https://github.com/mochi-fish/dsh-fish/blob/main/docs/releases/RELEASE-NOTES-1.1.6.md)。

## 1.1.5 · 2026-11-30

- 补记仅经桥投递时的回复，修正称呼导入与敏感片段脱敏。
- 回忆增加来源标签，数据页增加只读判决账。
- [完整说明与升级方式](https://github.com/mochi-fish/dsh-fish/blob/main/docs/releases/RELEASE-NOTES-1.1.5.md)。

## 更早版本

- [1.1.x、1.0.x、0.9.x 与 0.8.x 发布记录](https://github.com/mochi-fish/dsh-fish/blob/main/docs/releases/README.md)。
- 历史记录中的日期、测试数量与性能数据属于当时版本，不代表当前验证结果。
