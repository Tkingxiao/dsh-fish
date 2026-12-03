/**
 * toolreg.js —— 注册期工具清单，供权限、设置页与自检共同使用。
 *
 * use.js 的 withUseDuringRegistration 在 defineTool 阶段记录名称，不修改宿主服务。
 * 名称按注册顺序去重；定义后的实际注册若失败，清单仍可能包含该名称，由自检核对。
 * SCENE_TOOLS 登记仅在特定场景可用的工具及说明，不将其加入书房工具面。
 */

/** 这个进程里被她注册过的工具名（按注册顺序，重复注册只记一次）。 */
const registered = new Set()

/**
 * 由 withUseDuringRegistration 在定义阶段记录名称，不代表宿主已确认注册成功。
 * @param {string} name
 */
export function noteRegisteredTool(name) {
  const n = String(name ?? '').trim()
  if (n) registered.add(n)
}

/** 此刻记下来的全部工具名（可能为空：还没走过注册）。 */
export function registeredToolNames() {
  return [...registered]
}

/** 只给测试用：清空记账，免得上一个用例的注册漏进下一个。 */
export function forgetRegisteredTools() {
  registered.clear()
}

/**
 * 只有特定场合才给她的工具。键是工具名，值是场合说明（会原样显示在设置页）。
 * **新增这类工具时在这里加一行**；普通的（家里随时能用的）不用登记。
 */
export const SCENE_TOOLS = Object.freeze({
  bring_back: {
    scene: 'outing',
    why: '只有出门在外那趟才用得上：她在别的工区看上了某个文件，问能不能带回家。在家没有可带的东西。',
  },
})

/**
 * 这一版真的注册了哪些工具。还没注册过（比如测试里只跑路由）就退回传进来的兜底清单，
 * 保证界面与自检在没有活体的场景下仍然有一份可说的话。
 * @param {readonly string[]} [fallback]
 * @returns {string[]}
 */
export function liveFishTools(fallback = []) {
  const live = registeredToolNames()
  return live.length ? live : [...fallback]
}

/**
 * 家里随时能用的那些（场景工具除外）。
 * @param {readonly string[]} [fallback]
 * @returns {string[]}
 */
export function homeFishTools(fallback = []) {
  return liveFishTools(fallback).filter((n) => !SCENE_TOOLS[n])
}

/**
 * 场景工具连同场合说明，供设置页单列一组。
 * @param {readonly string[]} [names]
 * @returns {{name: string, scene: string, why: string}[]}
 */
export function sceneFishTools(names = registeredToolNames()) {
  return (names ?? [])
    .filter((n) => SCENE_TOOLS[n])
    .map((n) => ({ name: n, scene: SCENE_TOOLS[n].scene, why: SCENE_TOOLS[n].why }))
}
