/**
 * toolschema.js —— 将参数 DSL 转换为标准 JSON Schema。
 *
 * 插件不依赖宿主内部的 defineTool 转换逻辑，注册前需显式生成
 * { type:'object', properties:{...}, required:[...] }。
 * 否则简写可能直接到达 provider，触发 schema type:null 错误并阻断模型调用。
 */

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** 单个属性：去掉 DSL 专有的 required，递归处理 items / properties / enum */
function prop(spec) {
  if (!isObj(spec)) return { type: 'string' }
  const out = {}
  for (const [k, v] of Object.entries(spec)) {
    if (k === 'required') continue // DSL 专有，交给根级的 required 数组
    if (k === 'items') out.items = prop(v)
    else if (k === 'properties') {
      out.properties = {}
      for (const [pk, pv] of Object.entries(v ?? {})) out.properties[pk] = prop(pv)
    } else out[k] = v
  }
  if (!out.type) out.type = 'string'
  return out
}

/**
 * @param {object} dsl 简写参数表：{ 参数名: { type, required?, ... } }
 * @returns {object} 标准 JSON Schema
 */
export function toJsonSchema(dsl) {
  // 已经是标准形态就原样返回（幂等，重复调用不会坏）
  if (isObj(dsl) && dsl.type === 'object' && isObj(dsl.properties)) return dsl

  const properties = {}
  const required = []
  for (const [name, spec] of Object.entries(isObj(dsl) ? dsl : {})) {
    properties[name] = prop(spec)
    if (isObj(spec) && spec.required === true) required.push(name)
  }
  return {
    type: 'object',
    properties,
    // provider 侧对"必填"只认根级 required 数组，属性上的 required:true 会被忽略
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  }
}
