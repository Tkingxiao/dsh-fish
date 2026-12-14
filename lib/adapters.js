// @ts-check
/**
 * 第三方适配入口（package export `@ssamurias/dsh-fish/adapters`）。
 *
 * 为什么单开一个文件：第三方只想登记来源/路由时，不必 import `lib/index.js` 带起整个插件；
 * 这里只转出登记函数和只读能力表，不导出任何内部实现。
 *
 * 溯源：2026-12-14 用户 m06838。
 */

export {
  CAPABILITIES_VERSION,
  capabilities,
  registerArchiveSource,
  registerMaterialSource,
  registerObserveRoute,
} from './capabilities.js'
