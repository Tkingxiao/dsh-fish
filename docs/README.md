# 文档导航

安装、升级和日常使用从 [README](../README.md) 开始；English overview 见 [README_en](https://github.com/mochi-fish/dsh-fish/blob/main/README_en.md)。文档按用途查阅，版本化设计说明不等同于当前功能承诺。

## 使用与接入

| 文档 | 用途 |
| --- | --- |
| [排查手册](troubleshooting.md) | 安装、升级、会话与运行故障 |
| [认人判据](认人判据.md) | 会话身份、桥接来源和现场核验 |
| [第三方插件约定](插件约定.md) | 独立插件的发布、接入和安全边界 |
| [素材契约](素材契约.md) | 外部材料的来源、引用与最小返回形状 |

## 会话压力与评估

| 文档 | 范围 |
| --- | --- |
| [会话压力界面 v0.3](session-pressure-ui-v0.3.md) | 页面入口与展示口径 |
| [完整技术设计 v1.1](session-pressure-design-v1.1.md) | 指标、架构、实现清单与待核实事项 |
| [容量建议 v0.1](session-capacity-advice-v0.1.md) | 实验建议及其边界 |
| [工具残留诊断 v2](tool-retention-diagnostics-v2.md) | 同请求、同估算口径 |
| [历史预测回测 v0.1](pressure-backtest-v0.1.md) | 共同样本和预测误差 |
| [综合压力 v0.2](composite-pressure-v0.2.md) / [v0.1](composite-pressure-v0.1.md) | 计算与缓存的演进背景 |
| [检索考卷与对照工具](../tools/README.md) | 200 题冻结集、各版本实测、容量与耗时、样本限制 |

## 版本与贡献

- [简约变更摘要](../CHANGELOG.md)：近期摘要和未发布改动。
- [发布记录索引](releases/README.md)：逐版官方说明与完整历史归档。
- [贡献指南](https://github.com/mochi-fish/dsh-fish/blob/main/CONTRIBUTING.md) / [开发约束](../AGENTS.md)：环境、验证与改动边界。
- [安全报告](https://github.com/mochi-fish/dsh-fish/blob/main/SECURITY.md)：私下报告漏洞。

## 维护约定

现行说明放在对应主题文档中，新增文档在此登记。历史发布正文保留当时的日期、数字和结论，更新路径时只修链接；新版本另建记录。评测需区分合成夹具、真实样本和保留集，说明版本、指标、运行方式与局限，不能把历史成绩当作当前实测。具体发布流程见 [贡献指南](https://github.com/mochi-fish/dsh-fish/blob/main/CONTRIBUTING.md#文档与发布记录)。
