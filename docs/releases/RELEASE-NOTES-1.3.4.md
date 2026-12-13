[← 全部版本](https://github.com/mochi-fish/dsh-fish/blob/main/docs/releases/README.md)

# 1.3.4 · 0.3.0 拿掉 tools.view 之后，收窄还能下刀

2026-12-13

这一版只做 DSH 0.3.0 的兼容收口。1.3.3 已经把 `engines.dsh` 放宽到整个 0.3.0 系列，插件能装上；装上之后还有一个真断点：0.3.0 把 `tools.view()` 收掉了，只留 `getAll(scope)`，工具面收窄拿不到名册，整批白名单下不去。这一版改用 `getAll` 合成视角，冷启动和热更新都能恢复收窄。

---

## 0.3.0 拿走了 tools.view

- 老代码从 `agent.ctx.tools.view(agent).restrictableNames/visible` 读视角；0.3.0 没有这个函数。
- `named=false` 时，fish 把自己的工具名也交给 `restrict({ allow })`；0.3.0 的 `restrict` 只认 inherited 名字，遇到自家名字整批抛错，重试多次都下不成刀。
- 后果不是报错，而是「工具面没被收窄」：该挡的没挡，身份文档里的「手边有什么」也可能念错。

## 修法

- 新增 `toolsViewOf(agent)`：有 `view` 走旧路；没有就用 `getAll(agent)` 拿此刻可见的名字，再用运行时 `names(agent).restrictable` 补 inherited 名册；连 `names` 都拿不到时，退回「可见名字 + 记住的旧名册 − fish 自家工具」。
- `visibleToolsOf`、`bucket`、守卫话术、`reconcileAgents`、`refreshFrom`、`maskForeign` 全部改走这一个入口；`maskForeign` 与守卫话术仍只看 `visible`，不拿 `restrictableNames` 冒充「手边有什么」。
- 热更新放宽白名单时，旧刀已经把 `getAll` 裁窄，所以用 `names(agent).restrictable` 补回被裁掉的 inherited 名字；没有 `names` 的宿主用 `rememberFromView` 记下的旧名册补。
- fish 自己的名字不再交给 `restrict()`。

## 验证

- 新增 3 条回归：0.3.0 冷启动第一拍收窄；有 `names()` 的热更新；没有 `names()` 的热更新。
- 全量 `node --test`：**4420 条 / 310 个测试文件全绿**；`doc-check` 4420/310，`pack-check`、`build-client --check`、`build-map-html --check` 见发布记录。
- 顺手把一条按真实时钟写死 `2026-12-12` 的便条日期断言固定到该时刻，避免隔天全量红。

## 这次没做

- 没有做真实桌面壳、真实模型回合、实际重启与跨平台矩阵；`dshReleases` 里 `0.3.0-rc.1` 仍标 `unknown`，不冒充 `compatible`。
- `dsh-memory-evolve` 的 `ctx.root` 报错不是本插件：它读的是 Cordis 4 已移除的 `ctx.root`，修法是 `ctx[Context.root]` 或 `Symbol.for('cordis.root')`。
- 下一轮再按模块细查 0.3.0 的会话、提示词、身份、记忆后端与客户端。

[← 全部版本](https://github.com/mochi-fish/dsh-fish/blob/main/docs/releases/README.md)
