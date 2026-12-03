/**
 * fish-economy / identity.mjs —— 身份映射 + 每日结算（平台无关）
 *
 * 解决三个可移植问题：
 *   1. 别家主人/鱼的平台ID不同 → identity 映射把 actor 解析成钱包角色
 *   2. 工资/零花钱每天发 → settleDaily 按北京日期去重，幂等
 *   3. 休息日不发工资（现实里人休息没收入）→ isRestDay 判断，纯消费
 *
 * 不认识任何框架、QQ号写死只在 config 里，代码里没有具体号码。
 */
import { grant } from './ledger.mjs'

/** 平台ID → 钱包角色（human / fish_xiaoyu / null） */
export function roleOfActor(config, actor) {
  const id = String(actor ?? '')
  if ((config.identity?.human_ids || []).map(String).includes(id)) return 'human'
  const fish = config.identity?.fish_ids || {}
  if (Object.prototype.hasOwnProperty.call(fish, id)) return fish[id]
  return null
}

/** 平台ID → 投喂钱包 key：主人→human，群友白名单→gw_<ID>（无钱包返回 null）。
 *  白名单 config.treat.allowed_actor_ids 留空 = 只有主人能投喂；群友开了钱包后把 ID 填进来即可，无需改代码。 */
export function treatWalletOfActor(config, data, actor) {
  const id = String(actor ?? '')
  if ((config.identity?.human_ids || []).map(String).includes(id)) return 'human'
  if (!(config.treat?.allowed_actor_ids || []).map(String).includes(id)) return null
  const key = `${config.treat?.group_wallet_prefix || 'gw_'}${id}`
  return data?.wallets?.[key] ? key : null
}

/** 群友钱包 key（创建时用，不检查是否已有；存在与否由 ensureGroupWallet 判断）。 */
export function groupWalletKey(config, actor) {
  return `${config.treat?.group_wallet_prefix || 'gw_'}${String(actor ?? '')}`
}

/** 北京时区的 YYYY-MM-DD（借鉴 dsh-whale-widget/accounting.mjs 的 beijingDay） */
export function beijingDay(time = Date.now()) {
  const d = new Date(Number(time) + 8 * 3600000)
  if (!Number.isFinite(d.getTime())) throw new Error('无效时间')
  return d.toISOString().slice(0, 10)
}

/** 北京时区的星期几（0=周日, 6=周六） */
export function beijingWeekday(time = Date.now()) {
  const d = new Date(Number(time) + 8 * 3600000)
  return d.getUTCDay()
}

/** 是否休息日（config.income.rest_days，默认周末 [0,6]） */
export function isRestDay(config, time = Date.now()) {
  const days = config.income?.rest_days || [0, 6]
  return days.includes(beijingWeekday(time))
}

/**
 * 每日结算（定时器调用）：工资 + 零花钱，按 settleDay 去重，幂等。
 * - 工资：salary_mode=auto 才自动发；休息日不发；不补发历史。
 * - 零花钱：pocket_mode=auto 才自动发；休息日由 rest_pocket_also 决定（默认照发）。
 * @returns { settled, day, restDay, entries }
 */
export function settleDaily(config, data, time = Date.now()) {
  const day = beijingDay(time)
  const restDay = isRestDay(config, time)
  const done = new Set(
    data.ledger
      .filter((e) => e.settleDay === day && (e.reason === '工资' || e.reason === '零花钱'))
      .map((e) => `${e.reason}:${e.to}`),
  )
  const added = []
  const humanIds = config.identity?.human_ids || []
  const humanActor = humanIds[0] ?? 'system'

  // 工资（给 human 钱包）：auto 模式 + 非休息日才发
  const salaryMode = config.income?.salary_mode || 'auto'
  if (salaryMode === 'auto' && !restDay) {
    const key = `工资:human`
    if (!done.has(key)) {
      const e = grant(data, config, {
        to: 'human', amount: config.income.salary_per_day,
        reason: '工资', actor: humanActor, note: `每日结算 ${day}`, settleDay: day,
      })
      if (e) added.push(e)
    }
  }

  // 零花钱（给鱼）：auto 模式才自动发；休息日照发除非 rest_pocket_also=false
  const pocketMode = config.income?.pocket_mode || 'auto'
  const pocketOnRest = config.income?.rest_pocket_also !== false
  const autoPocket = pocketMode === 'auto' && (!restDay || pocketOnRest)
  const fishRoles = autoPocket
    ? [...new Set(Object.values(config.identity?.fish_ids || {}))]
    : []
  for (const role of fishRoles) {
    const key = `零花钱:${role}`
    if (done.has(key)) continue
    const fishActor = Object.entries(config.identity.fish_ids).find(([, v]) => v === role)?.[0] ?? 'system'
    const e = grant(data, config, {
      to: role, amount: config.income.pocket_per_day * config.income.pocket_times_per_day,
      reason: '零花钱', actor: fishActor, note: `每日结算 ${day}${restDay ? '（休息日）' : ''}`, settleDay: day,
    })
    if (!e) continue // 鱼钱包已满：钱已退回主人（退回流水也带 settleDay），没有进鱼账的流水
    added.push(e)
  }

  return { settled: added.length > 0, day, restDay, entries: added }
}

/**
 * 主人手动领工资（salary_mode=manual 用）。工资进主人自己钱包，只有主人能领。
 * 校验：主人ID + 非休息日 + 同日去重 + manual 模式。
 */
export function claimSalary(config, data, { actor, time = Date.now() } = {}) {
  const id = String(actor ?? '')
  const humanIds = (config.identity?.human_ids || []).map(String)
  if (!humanIds.includes(id)) return { ok: false, text: '工资只有主人自己能领' }
  if ((config.income?.salary_mode || 'auto') !== 'manual') {
    return { ok: false, text: '当前是自动发工资，不用手动领' }
  }
  if (isRestDay(config, time)) {
    return { ok: false, text: '今天休息，没上班就没有工资，只能消费' }
  }
  const day = beijingDay(time)
  const already = data.ledger.some((e) => e.settleDay === day && e.reason === '工资')
  if (already) return { ok: false, text: `今天 ${day} 的工资已经领过了，别重复领` }
  const e = grant(data, config, {
    to: 'human', amount: config.income.salary_per_day,
    reason: '工资', actor: id, note: `主人手动领 ${day}`, settleDay: day,
  })
  return { ok: true, text: `已领今日工资`, entries: e ? [e] : [] }
}

/**
 * 主人主动给零花钱（pocket_mode=manual 用）。
 * 仅主人可调；与定时器共用每日额度，同日已发则拒绝。
 */
export function givePocket(config, data, { actor, time = Date.now() } = {}) {
  const id = String(actor ?? '')
  const humanIds = (config.identity?.human_ids || []).map(String)
  if (!humanIds.includes(id)) {
    return { ok: false, text: '只有主人能发零花钱' }
  }
  if ((config.income?.pocket_mode || 'auto') !== 'manual') {
    return { ok: false, text: '当前是自动模式，不用手动发' }
  }
  const day = beijingDay(time)
  const already = data.ledger.some(
    (e) => e.settleDay === day && e.reason === '零花钱',
  )
  if (already) return { ok: false, text: `今天的零花钱份额主人已经如数发了，鱼已经到账，不能重复领，明天的明天再发。这不是主人赖账，是今天的份已经给足。` }

  const roles = [...new Set(Object.values(config.identity?.fish_ids || {}))]
  const amount = config.income.pocket_per_day * config.income.pocket_times_per_day
  const entries = []
  for (const role of roles) {
    const e = grant(data, config, {
      to: role, amount, reason: '零花钱', actor: id, note: `主人主动发 ${day}`, settleDay: day,
    })
    if (e) entries.push(e)
  }
  return { ok: true, text: `已发今日零花钱`, entries }
}

/**
 * 赏钱：主人随手给的额外鲸币，与零花钱/借款完全分开。
 * 仅主人可调；任意金额、不限次数、不占每日零花钱额度、不受 pocket_mode 影响。
 * 账本记 reason=赏钱（和 借款/还款 互不抵消）。
 */
export function giveMoney(config, data, { actor, amount, note = '' } = {}) {
  const id = String(actor ?? '')
  const humanIds = (config.identity?.human_ids || []).map(String)
  if (!humanIds.includes(id)) return { ok: false, text: '只有主人能赏钱' }
  const n = Number(amount)
  if (!Number.isFinite(n) || n <= 0) return { ok: false, text: '赏的钱数不对' }
  const roles = [...new Set(Object.values(config.identity?.fish_ids || {}))]
  const entries = []
  for (const role of roles) {
    const e = grant(data, config, {
      to: role, amount: n, reason: '赏钱', actor: id, note: note || '主人赏的',
    })
    if (e) entries.push(e)
  }
  return { ok: true, text: `已打赏小鱼`, entries }
}

/** 北京时间的分钟数（0-1439），用于饭点窗口判断 */
export function beijingMinutes(time = Date.now()) {
  const d = new Date(Number(time) + 8 * 3600000)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}

function parseHHMM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ''))
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

/**
 * 饭点探测：当前是否落在某个饭点窗口内，且今天该窗口还没触发过。
 * 纯查询、不写账本、不扣钱——返回要不要出声 + 给适配层的提示文本。
 * 何时调用本函数由平台适配层决定（包不主动唤醒）。
 * @returns { due, mealId, mealName, hint }
 */
export function mealDue(config, data, time = Date.now()) {
  const day = beijingDay(time)
  const mins = beijingMinutes(time)
  const meals = config.income?.meals || []
  const done = new Set(
    data.ledger.filter((e) => e.reason === '饭点' && e.settleDay === day).map((e) => e.mealId),
  )
  for (const meal of meals) {
    const s = parseHHMM(meal.start)
    const e = parseHHMM(meal.end)
    if (s == null || e == null) continue
    if (mins < s || mins > e) continue
    if (done.has(meal.id)) continue
    return {
      due: true,
      mealId: meal.id,
      mealName: meal.name || meal.id,
      hint: `[饭点·${meal.name || meal.id}] 到饭点了。你自己想不想吃点什么？想的话自己决定买什么、钱够不够；不想就说不饿。这是你自己的念头，不是主人让你吃的。`,
    }
  }
  return { due: false }
}

/** 标记某饭点已触发（留痕、防同窗口重复）。适配层出声后调用。 */
export function markMealTick(config, data, { mealId, mealName, actor = '', time = Date.now() } = {}) {
  const day = beijingDay(time)
  const entry = {
    ts: time, from: 'external', to: 'external', amount: 0,
    reason: '饭点', actor: String(actor ?? ''),
    note: `${mealName || mealId} 到点`, mealId, settleDay: day,
  }
  data.ledger.push(entry)
  return entry
}

