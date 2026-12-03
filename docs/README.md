# 文档索引

- **安装与使用**：[README](../README.md)
- **近期变更摘要**：[CHANGELOG](../CHANGELOG.md)
- **发布记录索引**：[docs/releases/README](releases/README.md)
- **完整历史变更**：[docs/releases/CHANGELOG](releases/CHANGELOG.md)
- **检索考卷（诊断工具，不是 CI 门槛）**：[tools/README](../tools/README.md)

开发与维护说明：

- [仓库约束](../AGENTS.md)：设计边界、数据完整性与验证要求。
- [贡献指南](https://github.com/mochi-fish/dsh-fish/blob/main/CONTRIBUTING.md)：开发流程、注释与文档规范（在线仓库文件）。
- [安全边界](https://github.com/mochi-fish/dsh-fish/blob/main/SECURITY.md)：数据、网络、执行边界与私有报告方式（在线仓库文件）。

技术契约与设计说明：

- [观测站](webui.md)：入口、数据边界、接口与页面维护。
- [会话身份判据](认人判据.md)：会话登记、桥接认领与消息记账。
- [素材契约](素材契约.md)：结构化内容的校验、分级与接入。
- [第三方插件约定](插件约定.md)：发布元数据、工具接入与数据边界。
- [故障排查](troubleshooting.md)：安装、升级、会话与输出异常。
- 压力面板设计与回测：`session-pressure-design-v1.1.md`、`session-pressure-ui-v0.3.md`、`composite-pressure-v0.1.md`、`composite-pressure-v0.2.md`、`pressure-backtest-v0.1.md`、`session-capacity-advice-v0.1.md`、`tool-retention-diagnostics-v2.md`。

压力设计与回测文档中的版本、日期和测量结果描述对应阶段，不自动构成当前实现保证。历史发布说明与设计原则原文保留其版本语境。

链接规则：`README.md` 与 `CHANGELOG.md` 指向 `docs/` 时使用 GitHub 绝对地址，以兼容 npm 页面；`docs/` 内部互链使用相对地址。贡献与安全文件仅在仓库提供，不应作为 npm 离线资料的必需入口。
