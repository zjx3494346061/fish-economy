/**
 * fish-economy 隐藏调试台（单机作弊码 / CLI）
 *
 * 只从终端跑，绝不注册成 LLM 工具——模型看不到、碰不到。
 * 三重隔离：① 独立进程（不在 DSH/模型里）② debug.enabled 总开关 ③ 操作人=config 里主人。
 *
 * 用法（在包目录）：
 *   node console.mjs grant 5000          # 给主人钱包注资（流水记 调试:注资）
 *   node console.mjs grant 5000 fish_xiaoyu   # 给小鱼注资
 *   node console.mjs ledger              # 看最近 10 条流水
 *   node console.mjs context             # 看当前注入的 menu + 账本摘要
 *   node console.mjs meal                # 手动跑一次饭点判定（只判定，不改账本）
 *   node console.mjs on / off            # 打开/关闭 debug 开关（改 config.json）
 */
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import { loadConfig, load, save, grant, spendMoney, debtOf } from './ledger.mjs'
import { menuText, ledgerSummary } from './tools.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CONFIG_PATH = path.join(HERE, 'config.json')

function resolveLedger(config) {
  let p = String(config.ledger?.file || '').trim() || '{DSH_HOME}/economy.json'
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  p = p.replace(/\{DSH_HOME\}/g, dshHome)
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(2))
  return process.env.FISH_ECONOMY_LEDGER || (path.isAbsolute(p) ? p : path.resolve(HERE, p))
}

const [cmd, ...args] = process.argv.slice(2)
let config = loadConfig(CONFIG_PATH)

function readCfg() { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) }
function writeCfg(c) { fs.writeFileSync(CONFIG_PATH, JSON.stringify(c, null, 2) + '\n', 'utf8') }
const isHuman = () => {
  const ids = (config.identity?.human_ids || []).map(String)
  const actor = String(process.env.FISH_DEBUG_ACTOR || ids[0] || '')
  return ids.includes(actor) ? actor : null
}
const gate = () => {
  if (config.debug?.enabled !== true) { console.log('[调试台] 未开启（config.debug.enabled=false）。先跑：node console.mjs on'); return false }
  if (!isHuman()) { console.log('[调试台] 操作人不是主人，拒绝。'); return false }
  return true
}

if (cmd === 'on' || cmd === 'off') {
  const c = readCfg()
  c.debug ||= {}
  c.debug.enabled = cmd === 'on'
  writeCfg(c)
  console.log(`[调试台] 已${cmd === 'on' ? '打开' : '关闭'}。config.debug.enabled=${c.debug.enabled}`)
  process.exit(0)
}

// help / on / off 不需解锁；其余命令受三重锁
if (cmd && cmd !== 'help' && !gate()) process.exit(1)

const file = resolveLedger(config)

if (cmd === 'grant') {
  const amount = Number(args[0])
  const to = args[1] || 'human'
  if (!Number.isFinite(amount) || amount <= 0) { console.log('用法：grant 5000 [human|fish_xiaoyu|gw_<ID>]'); process.exit(1) }
  const d = load(file)
  try {
    const e = grant(d, config, { to, amount, reason: '调试:注资', actor: isHuman(), note: '调试台加钱' })
    save(file, d)
    console.log(`[调试] 已给 ${to} 注资，流水记「${e.reason}」。余额 ${d.wallets[to].balance / config.ledger.scale} ${config.currency}`)
  } catch (e) { console.error('[调试] 加钱失败：' + e.message); process.exit(1) }
} else if (cmd === 'deduct') {
  const amount = Number(args[0])
  const owner = args[1] || 'human'
  if (!Number.isFinite(amount) || amount <= 0) { console.log('用法：deduct 5000 [human|fish_xiaoyu]'); process.exit(1) }
  const d = load(file)
  try {
    spendMoney(d, config, { owner, amount, reason: '调试:扣款', actor: isHuman(), note: '调试台扣钱' })
    save(file, d)
    console.log(`[调试] 已从 ${owner} 扣款，流水记「调试:扣款」。余额 ${d.wallets[owner].balance / config.ledger.scale} ${config.currency}`)
  } catch (e) { console.error('[调试] 扣钱失败：' + e.message + '（余额不够？）'); process.exit(1) }
} else if (cmd === 'ledger') {
  const d = load(file)
  const recent = (d.ledger || []).slice(-10)
  if (!recent.length) { console.log('[调试] 账本还是空的'); process.exit(0) }
  for (const e of recent) {
    const t = new Date(e.ts || 0).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
    console.log(`${t}  ${e.reason}  ${e.amount / config.ledger.scale}  (${e.from}→${e.to})`)
  }
  console.log(`欠款：${debtOf(d, config)} ${config.currency}`)
} else if (cmd === 'context') {
  const d = load(file)
  console.log('=== MENU ===\n' + menuText(config))
  console.log('\n=== LEDGER SUMMARY ===\n' + ledgerSummary(d, config))
} else if (cmd === 'meal') {
  const { mealDue } = await import('./identity.mjs')
  const r = mealDue(config, load(file))
  console.log(r.due ? `[调试·饭点] ${r.mealName}：${r.hint}` : '[调试·饭点] 现在不在饭点窗口，或今天已问过。')
} else {
  console.log('fish-economy 调试台用法：')
  console.log('  node console.mjs grant 数量 [human|fish_xiaoyu|gw_<ID>]  给钱包注资')
  console.log('  node console.mjs deduct 数量 [human|fish_xiaoyu]         从钱包扣钱')
  console.log('  node console.mjs ledger                                  看最近流水')
  console.log('  node console.mjs context                                 看注入的菜单+账本摘要')
  console.log('  node console.mjs meal                                    手动判饭点')
  console.log('  node console.mjs on | off                                开/关调试台')
}
