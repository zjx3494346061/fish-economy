/**
 * fish-economy / goods.mjs —— 商品扩展包插槽（Node 版）
 *
 * 单一真相源：内置 config.items + goods/*.json 合并成一份最终清单。
 * loadConfig() 在加载层就把 items 换成合并结果，下游（menuText/buyHandler/economy_context）不改。
 *
 * 包格式（goods/*.json）：
 * { "id":"luxury_pack", "name":"奢侈品包", "version":"1.0.0", "enabled":true,
 *   "items":[ { "id":"...", "name":"...", "price":0, ... } ] }
 *
 * 规则：基础=config.items；按文件名排序加载；同 id 后加载覆盖先加载；坏包跳过不致命。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

function isItem(x) {
  return x && typeof x === 'object'
    && typeof x.id === 'string' && x.id.trim()
    && typeof x.name === 'string' && x.name.trim()
    && typeof x.price === 'number' && Number.isFinite(x.price)
}

/** 合并内置 items 与扩展包，返回 { items, diag }。 */
export function loadItemsWithDiag(config, goodsDir, extraDir = null) {
  const base = Array.isArray(config.items) ? config.items : []
  const merged = new Map()
  for (const i of base) if (isItem(i)) merged.set(String(i.id), { ...i })
  const diag = { packages: [], skipped: [] }

  const goodsCfg = config.goods && typeof config.goods === 'object' ? config.goods : {}
  const d = goodsDir || goodsCfg.dir || path.join(HERE, 'goods')
  // 主目录在先，extraDir（扩展包插件共享目录）在后 → 后加载覆盖先加载
  const extra = extraDir || goodsCfg.extra_dir
  const dirs = [d, ...(extra && extra !== d ? [extra] : [])]

  for (const directory of dirs) {
    if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) continue
    for (const fn of fs.readdirSync(directory).sort()) {
      if (!fn.toLowerCase().endsWith('.json')) continue
      const p = path.join(directory, fn)
      try {
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8'))
        if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new Error('包根节点不是对象')
        if (pkg.enabled === false) { diag.skipped.push({ file: fn, reason: 'enabled=false' }); continue }
        if (!Array.isArray(pkg.items)) throw new Error('缺 items 数组')
        const good = pkg.items.filter(isItem)
        if (good.length !== pkg.items.length) diag.skipped.push({ file: fn, reason: '部分商品字段不合法（已跳过非法项）' })
        for (const i of good) merged.set(String(i.id), { ...i })
        diag.packages.push({ file: fn, id: pkg.id || fn, name: pkg.name || '', count: good.length })
      } catch (e) {
        diag.skipped.push({ file: fn, reason: String(e?.message || e) })
        continue
      }
    }
  }
  return { items: [...merged.values()], diag }
}

export function loadItems(config, goodsDir, extraDir = null) {
  return loadItemsWithDiag(config, goodsDir, extraDir).items
}
