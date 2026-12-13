# 文档入口

- **安装与使用**：[README](../README.md)
- **近期变更摘要**：[CHANGELOG](../CHANGELOG.md)
- **发布记录索引**：[docs/releases/README](releases/README.md)
- **完整历史变更**：[docs/releases/CHANGELOG](releases/CHANGELOG.md)
- **检索考卷（诊断工具，不是 CI 门槛）**：[tools/README](../tools/README.md)

下面这些是设计与契约说明，改代码前按主题查阅：

- [认人判据](认人判据.md)：哪条会话算她、桥来信怎么认。
- [素材契约](素材契约.md)：第三方工具返回的内容怎么进她的记忆。
- [troubleshooting](troubleshooting.md)：常见故障排查。
- [插件扩展与接入](插件扩展与接入.md)：第三方插件的接入方式、授权与边界（概览）。
- [外接扩展插件适配规则](外接扩展插件适配规则.md)：按扩展类型逐条的适配细则与验收清单。
- [第三方适配指南](第三方适配指南.md)：适配与替换的分界、稳定/实验/内部三层接口、申请与验收流程。
- [投影标注设计](投影标注设计.md)：身份文档里的判断、规矩、历史怎么带时间/来源/状态，以及字数退让顺序。
- [记忆后端协议](记忆后端协议.md)：可选记忆后端的契约、申请—确认与迁移事务。
- [宿主适配与接线](宿主适配与接线.md)：DSH 升级、登录失效、会话恢复、生命周期和源码烟测。
- 压力面板设计与回测：`session-pressure-design-v1.1.md`、`session-pressure-ui-v0.3.md`、`composite-pressure-v0.1.md`、`composite-pressure-v0.2.md`、`pressure-backtest-v0.1.md`、`session-capacity-advice-v0.1.md`、`tool-retention-diagnostics-v2.md`。

链接规则：仓库门面的 `README.md` 与 `CHANGELOG.md` 里指到 `docs/` 的链接写 GitHub 绝对地址（npm 页面上相对链接打不开）；`docs/` 内部互链、以及这里指向仓库根文件的链接写相对地址（仓库里和 npm 包里都能点开）。
