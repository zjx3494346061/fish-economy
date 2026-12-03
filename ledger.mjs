/**
 * fish-economy / ledger.mjs —— 账本核心（平台无关）
 *
 * 单位约定（统一，别再乱）：
 *   - config.json 里的金额（工资/零花钱/饭价/阈值/额度）= 元（可读数值）
 *   - 账本内部 wallets.balance 和 ledger[].amount = 整数最小单位（元 × scale）
 *   - 所有对外接口（addMoney/spendMoney/borrow/balance）的 amount 参数 = 元，内部转单位
 *   - balance() 返回元
 *
 * 账本文件路径由调用方注入；本模块绝不硬编码路径。硬契约见 ledger.schema.md 8 条不变量。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

import { loadItems } from './goods.mjs'

export function loadConfig(configPath = path.join(HERE, 'config.json')) {
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  // 单一真相源：所有消费入口都拿到合并了扩展包的 items
  cfg.items = loadItems(cfg, null, process.env.FISH_ECONOMY_GOODS_DIR || null)
  return cfg
}

function unitsOf(value, scale) {
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error('金额无效')
  const u = Math.round(n * scale)
  if (!Number.isSafeInteger(u)) throw new Error('金额超出可记账范围')
  return u
}

function emptyLedger() {
  return { version: 1, wallets: { human: { balance: 0 }, fish_xiaoyu: { balance: 0 } }, ledger: [] }
}

/** 读账本；文件不存在时按模板新建（不写盘，写盘由 save 负责）。 */
export function load(file) {
  if (!fs.existsSync(file)) return emptyLedger()
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (data?.version !== 1 || !data.wallets || !Array.isArray(data.ledger)) {
    throw new Error('账本结构异常，拒绝加载以防写花')
  }
  return data
}

/** 整份原子写回：临时文件 + rename；已有文件先留 .bak。 */
export function save(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak')
  fs.renameSync(tmp, file)
}

/** 查余额（元） */
export function balance(data, owner, config) {
  return data.wallets[owner].balance / config.ledger.scale
}

/** 是否挂穷标记（余额 <= 阈值：10 鲸币买不起 12 的饭，就该挂穷） */
export function isPoor(data, owner, config) {
  return data.wallets[owner].balance <= unitsOf(config.limits.poor_threshold, config.ledger.scale)
}

/**
 * 校验 9 条不变量，抛错即账本坏。纯函数，不改 data。
 * 注意 from/to  Equal 的"外部账户"（如 system）不在 wallets 里，只记流水不动余额。
 */
export function validate(data, config) {
  // 覆盖配置要求的钱包 + 账本里实际存在的所有钱包（含群友 gw_*），缺一个都不许过
  const owners = [...new Set([...(config.wallets?.owners || []), ...Object.keys(data.wallets)])]
  for (const o of owners) {
    const w = data.wallets[o]
    if (!w) throw new Error(`缺钱包 ${o}`)
    if (!Number.isSafeInteger(w.balance) || w.balance < 0) throw new Error(`钱包 ${o} 余额非法或为负`)
    // 无攒钱上限：鱼可一直攒，供将来买奢侈品/豪华服务
  }
  for (const e of data.ledger) {
    const zeroOk = e.amount === 0 && (e.reason === '免债' || e.reason === '饭点' || e.reason === '群友钱包开户')
    if (!Number.isSafeInteger(e.amount) || (e.amount <= 0 && !zeroOk)) throw new Error('流水金额非法')
    if (e.from === 'fish_xiaoyu' && e.to === 'fish_xiaoyu') throw new Error('鱼侧自转账非法')
  }
  // 逐条重放：历史流水必须能推出当前余额（append-only 的一致性证明）
  const replay = {}
  for (const o of owners) replay[o] = 0
  for (const e of data.ledger) {
    if (e.from in replay) replay[e.from] -= e.amount
    if (e.to in replay) replay[e.to] += e.amount
    if (Object.values(replay).some((v) => v < 0)) throw new Error('流水重放出现负余额')
  }
  for (const o of owners) {
    if (replay[o] !== data.wallets[o].balance) {
      throw new Error(`钱包 ${o} 余额与流水不一致（重放=${replay[o]} 实际=${data.wallets[o].balance}）`)
    }
  }
  return true
}

/**
 * 通用记账：改余额 + 追加流水，带不变量校验与失败回滚。
 * @param p {from,to,amount(元),reason,actor,note}
 */
export function record(data, config, p) {
  const scale = config.ledger.scale
  const amount = unitsOf(p.amount, scale)
  if (amount <= 0) throw new Error('金额必须为正')
  if (!p.from || !p.to) throw new Error('from/to 必填')
  if (p.from === p.to) throw new Error('from/to 不能相同')

  // 不变量4：鱼不能印钱——鱼余额增加只能来自 human（零花钱/借款）或 external（注册工资/外部注资）；
  // 群友钱包（gw_*）不在此限：由 external 注资（群友自己充值）即可，不能由鱼转给。
  // 禁止的是鱼自己作为 from 给自己或别人灌钱。
  if (p.to === 'fish_xiaoyu' && p.from !== 'human' && p.from !== 'external') {
    throw new Error('鱼不能印钱：鱼余额只能由 human 或 external 转入增加')
  }
  if (p.from === 'fish_xiaoyu' && p.to !== 'external') {
    throw new Error('鱼不能印钱：鱼的钱只能花向 external，不能转给其他钱包')
  }
  // 不变量9：投喂只能由付款方钱包 → external（小鱼收到的是实物，不是钱）；
  // 禁止借投喂名义把钱转给小鱼钱包（真要加钱走 give_money/赏钱）。
  if (p.reason.startsWith('请客:') && p.to !== 'external') {
    throw new Error('投喂是请实物，不能把鲸币转进小鱼钱包；要加钱请用赏钱')
  }
  // 余额不足提前拦，给出干净报错，别等 validate 抛"余额非法"
  if (p.from in data.wallets && data.wallets[p.from].balance < amount) {
    throw new Error('鲸币不够')
  }
  // 不变量5：借债方向——只允许鱼收钱（from=human 或 external），且 reason 必须是借款；
  // 借款走 external（预支未来零花钱，不从主人当前钱包扣），语义由 reason 表达。
  if (p.reason === '借款' && p.to !== 'fish_xiaoyu') {
    throw new Error('借债方向错误：只允许借给鱼')
  }

  const snapshot = JSON.parse(JSON.stringify(data))
  const entry = {
    ts: Date.now(),
    from: p.from, to: p.to, amount,
    reason: p.reason,
    actor: String(p.actor ?? ''),
    ...(p.note ? { note: String(p.note) } : {}),
  }
  if (p.from in data.wallets) data.wallets[p.from].balance -= amount
  if (p.to in data.wallets) data.wallets[p.to].balance += amount
  data.ledger.push(entry)
  try { validate(data, config) } catch (e) { Object.assign(data, snapshot); throw e }
  return entry
}

/** 外部注资：from=external（不在 wallets 里），to=指定钱包。用于工资发放。
 *  无攒钱上限——鱼可以一直攒，为将来买奢侈品/豪华服务留空间。settleDay 可选透传。 */
export function grant(data, config, { to, amount, reason, actor, note, settleDay }) {
  const e = record(data, config, { from: 'external', to, amount, reason, actor, note })
  if (settleDay) e.settleDay = settleDay
  return e
}

/** 鱼花钱：from=fish_xiaoyu, to=external（花掉了，不回主人兜里）。 */
export function spendMoney(data, config, { owner, amount, reason, actor, note }) {
  return record(data, config, { from: owner, to: 'external', amount, reason, actor, note })
}

/**
 * 投喂：付款方出鲸币（from=付款钱包），鱼收到实物/体验（to=external，不进钱），
 * 与「鱼自己买」（from=fish_xiaoyu）区分开。付款方钱包不足会抛「鲸币不够」。
 * 账本语义见 ledger.schema.md 不变量 9。
 */
export function treatMoney(data, config, { from, amount, reason, actor, note }) {
  return record(data, config, { from, to: 'external', amount, reason, actor, note })
}

/**
 * 确保群友钱包存在：幂等，已存在则原样返回 false。
 * 钱包 key 由 group_wallets.key_prefix + 平台用户ID 拼成（如 gw_123456）。
 * 只建钱包、不注入余额；群友想真游玩还得由主人/管理员充值。
 */
export function ensureGroupWallet(data, { key, actor = '' } = {}) {
  const k = String(key ?? '').trim()
  if (!/^gw_[A-Za-z0-9_-]+$/.test(k)) throw new Error('群友钱包 key 不合法')
  if (data.wallets[k]) return false
  data.wallets[k] = { balance: 0 }
  data.ledger.push({
    ts: Date.now(), from: 'external', to: 'external', amount: 0,
    reason: '群友钱包开户', actor: String(actor ?? ''), note: `创建钱包 ${k}`,
  })
  return true
}

/** 借款：只许 fish 借 human，受额度封顶。 */
export function borrow(data, config, { amount, actor } = {}) {
  const u = unitsOf(amount, config.ledger.scale)
  data.meta ||= {}
  // meta.borrowQuota 统一存"元"（可读），不存单位，避免口径混乱
  const cap = config.limits.borrow_cap_days * config.income.pocket_per_day
  const used = data.meta.borrowQuota != null
    ? cap - data.meta.borrowQuota
    : data.ledger.filter((e) => e.reason === '借款').reduce((s, e) => s + e.amount, 0) / config.ledger.scale
  if (used + amount > cap) throw new Error('借款超出额度上限')
  const entry = record(data, config, { from: 'external', to: 'fish_xiaoyu', amount, reason: '借款', actor })
  data.meta.borrowQuota = cap - used - amount
  return entry
}

/** 当前欠款（元）= 累计借款 − 累计还款 − 累计免债额。从流水实时算，不单独存。 */
export function debtOf(data, config) {
  const s = config.ledger.scale
  const borrowed = data.ledger.filter((e) => e.reason === '借款').reduce((a, e) => a + e.amount, 0)
  const repaid = data.ledger.filter((e) => e.reason === '还款').reduce((a, e) => a + e.amount, 0)
  const forgiven = (data.meta?.forgivenTotal || 0)
  return Math.max(0, (borrowed - repaid) / s - forgiven)
}

/**
 * 是否逾期：有欠款，且最近一笔未还清的借款距今超过 overdue_lock_days 天。
 * 还清/免债后欠款归零，自然不逾期（无需显式解锁）。
 */
export function isOverdue(data, config, time = Date.now()) {
  const debt = debtOf(data, config)
  if (debt <= 0) return false
  const borrows = data.ledger.filter((e) => e.reason === '借款')
  if (!borrows.length) return false
  const latest = Math.max(...borrows.map((e) => Number(e.ts) || 0))
  const days = config.limits.overdue_lock_days ?? 3
  return (time - latest) > days * 24 * 3600000
}

/** 鱼还钱：from=fish_xiaoyu, to=external，流水 reason=还款。欠款不够还时报错。 */
export function repay(data, config, { amount, actor } = {}) {
  const debt = debtOf(data, config)
  if (amount > debt) throw new Error('还款超出欠款（还超了，数字不往外说）')
  return record(data, config, { from: 'fish_xiaoyu', to: 'external', amount, reason: '还款', actor })
}

/** 免债：状态复位 + 留痕（不变量8）。只有主人能免债。 */
export function forgive(data, config, { actor, note } = {}) {
  // 权限：只有主人（identity.human_ids）能免债。群聊里尤其关键，防止群友诱导免债。
  const humanIds = (config.identity?.human_ids || []).map(String)
  if (!humanIds.includes(String(actor ?? ''))) throw new Error('只有主人能免债')
  const cap = config.limits.borrow_cap_days * config.income.pocket_per_day // 元，与 borrow 口径一致
  const snapshot = JSON.parse(JSON.stringify(data))
  data.meta ||= {}
  const owed = debtOf(data, config)
  // 免债额进 meta（不是流水，因为免债不产生资金流），用于 debtOf 冲减；流水仍留痕
  data.meta.forgivenTotal = (data.meta.forgivenTotal || 0) + owed
  data.meta.debt = 0
  data.meta.overdueLock = false
  data.meta.borrowQuota = cap
  data.ledger.push({
    ts: Date.now(), from: 'human', to: 'fish_xiaoyu', amount: 0,
    reason: '免债', actor: String(actor ?? ''), note: note ?? (owed > 0 ? `免去 ${owed} 鲸币` : ''),
    effect: 'reset_state_keep_ledger', forgivenAmount: owed,
  })
  try { validate(data, config) } catch (e) { Object.assign(data, snapshot); throw e }
  return data.meta
}
