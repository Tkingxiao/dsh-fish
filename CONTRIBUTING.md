# 贡献指南

本项目接受功能、缺陷修复、性能和文档贡献。变更必须遵守 [AGENTS.md](AGENTS.md) 中的设计与工程约束，尤其是零依赖、事件流只追加、人格由事件形成和外部输入防护。测试通过不能替代设计审查。

## 开发环境

使用 Node.js 20 或更高版本。仓库不需要安装项目依赖；CI 在 Node.js 20、22、24 上运行测试。

在仓库根目录执行：

```bash
node --test
node scripts/build-client.mjs --check
node scripts/build-map-html.mjs --check
node .github/pack-check.mjs
node .github/doc-check.mjs --actual 3819
```

当前基线 **3819 条**，共 **268 个测试文件**。`--actual` 应填写本次完整测试的实际总数，不能用它代替测试运行。新增或删除测试时，同步更新 README、AGENTS、本文件和 PR 模板中的当前基线。

Node.js 20 不展开带引号的测试 glob，不使用 `node --test "test/*.test.mjs"`。为保持跨版本兼容，也不使用 `node --test test/`。受限环境的替代运行方式、跨文件干扰和子进程限制见 [AGENTS.md §6](AGENTS.md#6-验证要求)。所有测试失败都必须在提交前查明原因。

类型检查使用 JSDoc、`jsconfig.json` 和 `lib/types.d.ts`。按 CI 的固定版本执行，不将 TypeScript 写入项目依赖：

```bash
npx --yes -p typescript@5.8.3 tsc -p jsconfig.json --noEmit
```

## 变更要求

1. `dependencies`、`peerDependencies`、`devDependencies` 必须保持 `{}`，使用 Node.js 内置模块和宿主服务。
2. 设置页只提供环境参数，不新增人格、好感度或关系分数设置。
3. 新工具、新接口和外部文本来源必须经过 `lib/guard.js`，不得绕过既有输入防护。
4. `events.jsonl` 只追加；修订通过新事件表达，重置和恢复必须封存旧数据。
5. 新增、改名或删除工具时，同步更新 `test/toolmap.test.mjs` 的 `MAP` 或 `lib/toolreg.js` 的 `SCENE_TOOLS`。
6. 客户端修改位于 `lib/client/*.js`，完成后运行 `node scripts/build-client.mjs`，提交同步生成的 `lib/client.js`。
7. 星图页面修改位于 `lib/memorymap-page.html`，运行 `node scripts/build-map-html.mjs` 并提交生成模板。观测站入口、接口与数据边界见 [维护说明](docs/webui.md)。

界面文案统一使用“你”，不使用独立的第三人称“他”；“其他”等词素不受此限。成长机制统一称为“四个阶段 / 三道瓶颈”，立场仅在四个阶段完成后形成。相关检查见 `test/p5.test.mjs`、`test/principle.test.mjs`、`test/principle-zoom.test.mjs` 和 `test/stance.test.mjs`。

模型读取的模板句使用 `{T}` 表示主人，由 `fillOwner(text, pronoun)` 填充；旁观者固定文案的称谓规则见 [AGENTS.md §4](AGENTS.md#4-文案与称谓)。这些规则不用于改写对话、日记、引用或事件原文。

## 注释与文档规范

- 注释说明职责、约束、实现原因、兼容性或失败行为；删除重复代码含义的叙述。
- 使用简洁、客观的技术表述。聊天编号、临时方案代号、反馈转述和修复过程不作为长期注释保留。
- 必要的兼容版本、接口样例、时间边界和可追踪的 issue / PR 编号可以保留；具体变更历史记录在 CHANGELOG 或发布说明中。
- JSDoc 与实际签名一致，保留类型、参数、返回值及检查指令。引用和用户原文保持原样。
- 文档按用途组织：README 说明安装与使用，AGENTS 规定约束，本文件说明贡献流程，`docs/` 保存技术契约与设计说明，`docs/releases/` 保存历史版本记录。
- 现行文档以源码为依据，明确默认值、启用条件、限制和失败结果；历史方案和测量结果标注适用版本或日期，不表述为当前保证。
- README 与 CHANGELOG 指向 `docs/` 的链接使用 GitHub 绝对地址；`docs/` 内部互链使用相对地址，以兼容仓库与 npm 包阅读。

## 第三方扩展

私人扩展应作为独立 DSH 插件保存在仓库外，不添加到本仓库的 `lib/`、`plugin/`、`user-plugins/` 或 `extras/`。通过 `dsh plugin --profile <profile> add "link:<插件目录>"` 安装，再将工具名加入 `config.tools.allow`。

推荐社区插件时，在 README 的扩展说明中添加来源链接，代码保留在对方仓库。完整约定见 [第三方插件约定](docs/插件约定.md)。

## 问题报告

使用 [issue 模板](.github/ISSUE_TEMPLATE)，提供以下信息：

- 插件版本：设置页“插件”栏或 profile 中 `node_modules/@ssamurias/dsh-fish/package.json` 的 `version`。
- DSH 版本、profile 名称，以及桌面版或 Node.js 启动方式。
- `node tools/check-install.mjs` 的输出、最小复现步骤及相关脱敏日志。

插件未加载、设置页为空或升级未生效时，先运行安装检查脚本。该脚本不依赖插件成功加载。

涉及秘密外发、未经授权的数据访问或 `lib/guard.js` 绕过的问题，请按 [SECURITY.md](SECURITY.md) 私下报告，不公开发布凭据或复现数据。

## 许可

提交 PR 表示同意贡献以本仓库的 MIT 许可发布。移植代码或文字时，必须在 PR 描述中注明来源与授权。
