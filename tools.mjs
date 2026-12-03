/**
 * fish-economy / tools.mjs —— 六个工具的实现（平台无关）
 *
 * 只依赖 ledger.mjs + config.json + worldview.md，不认识任何框架。
 * 平台适配层（index.js / AstrBot 插件等）只负责把这些函数注册成框架的工具。
 * 每个 execute 返回 { text } 纯文本，兼容任何平台的回复通道。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  loadConfig, load, save, grant, spendMoney, treatMoney, ensureGroupWallet, borrow, repay, forgive,
  balance, isPoor, debtOf, isOverdue,
} from './ledger.mjs'
import {
  roleOfActor, givePocket, giveMoney, claimSalary, mealDue, markMealTick,
  treatWalletOfActor, groupWalletKey, beijingDay,
} from './identity.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CONFIG = loadConfig(path.join(HERE, 'config.json'))
export { CONFIG } // 导出配置引用，供自测临时改开关（生产消费者不应改它）

/** owner 参数既可能是钱包 key（human/fish_xiaoyu），也可能是平台用户ID → 统一解析成钱包 key */
export function resolveOwner(value, config = CONFIG) {
  const v = String(value ?? '')
  if ((config.wallets.owners || []).includes(v)) return v
  return roleOfActor(config, v) || v
}

/** 账本文件路径由宿主注入；默认放在包目录（仅开发自测用），正式由适配层指定。 */
export function makeStore(ledgerFile) {
  return {
    read: () => load(ledgerFile),
    write: (d) => save(ledgerFile, d),
    file: ledgerFile,
  }
}

/** 工具清单元数据（description 写得更勾人，引导模型在相关话题调用） */
export const TOOL_DEFS = [
  {
    name: 'economy_context',
    description: '查鲸币世界观：涉及鲸币、钱、买饭、大白饭、借钱、还钱、欠款、穷、零花钱、工资时必须先查。返回鱼该怎么想怎么感受。',
    parameters: {},
  },
  {
    name: 'balance',
    description: '查调用者自己的钱包余额和穷标记——只有以小鱼身份调用时才查小鱼钱包，网页/API里以普通用户身份调用会认不出。主人想查小鱼钱包或家底请用 wallet_overview，别用这个。',
    parameters: { actor: '查钱包的本人标识' },
  },
  {
    name: 'wallet_overview',
    description: '主人专属：一次查全部钱包（工资余额、小鱼钱包、欠款、穷标记）。主人问「小鱼还有多少钱/家底/余额」时用这个，不是 balance。默认拒绝报数，需打开查看钱包设置才报。只有主人能调。',
    parameters: { actor: '操作人标识（主人）' },
  },
  {
    name: 'buy',
    description: '花鲸币买商品（大白饭、芝士蛋糕、零食、衣服、娱乐等，具体看商品表）。这是你自己想吃/想要时自己掏钱买——主人问你想吃啥、聊到饭点、或者你自己馋了，都由你决定买不买、买哪个，不用等主人下令。钱不够会买不了并挂穷标记。',
    parameters: { owner: '谁买（一般 fish_xiaoyu）', item_id: '商品 id（rice=大白饭、fried_chicken=炸鸡、milk_tea=珍珠奶茶）', variant: '第一维度：炸鸡辣度=原味/微辣/中辣/特辣；奶茶甜度=无糖/少糖/标准糖', temperature: '第二维度（仅奶茶需要）：常温/冰/去冰。与甜度独立选，可任意组合' },
  },
  {
    name: 'treat',
    description: '一键投喂：主人（或以后有钱包并被授权的群友）请小鱼吃/喝指定商品，花钱的人自己付款，小鱼收到实物、钱不进她钱包。主人说「请她吃/喝」「投喂她」「赏她一杯奶茶/蛋糕」时用；只请自己、或小鱼自己掏钱时用 buy。',
    parameters: { actor: '投喂人标识（平台用户ID，主人或白名单群友）', item_id: '商品 id（rice/cake/fried_chicken/milk_tea）', variant: '第一维度：炸鸡辣度=原味/微辣/中辣/特辣；奶茶甜度=无糖/少糖/标准糖', temperature: '第二维度（仅奶茶需要）：常温/冰/去冰' },
  },
  {
    name: 'treat_by_fish',
    description: '小鱼回请主人：花小鱼自己的鲸币，主人收到实物（钱不进主人钱包）。小鱼想请主人喝奶茶/吃东西、说「我请你」「请你喝一杯」时用；绝不动主人的钱。主人请小鱼用 treat。',
    parameters: { item_id: '商品 id（rice/cake/fried_chicken/milk_tea）', variant: '第一维度：辣度/甜度', temperature: '第二维度（仅奶茶）：常温/冰/去冰' },
  },
  {
    name: 'today_menu',
    description: '查小鱼某天一共吃了什么（只读账本：自己买的、主人请的、你请主人的）。主人问「今天/昨天/前天吃了啥」时用，只说吃食事项、绝不报钱数。',
    parameters: { when: '哪一天：今天/昨天/前天，或 YYYY-MM-DD。默认今天' },
  },
  {
    name: 'borrow',
    description: '鱼向主人借鲸币（预支未来零花钱）。鱼钱不够又要花时厚着脸皮借。受额度封顶。',
    parameters: { amount: '借多少鲸币', actor: '借款人标识' },
  },
  {
    name: 'repay',
    description: '鱼还鲸币给主人。有欠款时想还时用。',
    parameters: { amount: '还多少鲸币', actor: '还款人标识' },
  },
  {
    name: 'forgive',
    description: '主人免债：欠款清零、逾期锁解除、借款额度回满，流水留痕。主人心软/逗鱼时用。',
    parameters: { actor: '操作人标识（主人）' },
  },
  {
    name: 'give_pocket',
    description: '主人主动发当天那份零花钱（手动模式专用）。只有主人能调，每天只能发一次，固定30鲸币。想额外赏钱用 give_money。',
    parameters: { actor: '操作人标识（主人）' },
  },
  {
    name: 'give_money',
    description: '主人赏钱：额外的鲸币，任意金额、不限次数，跟每日零花钱和借款完全分开。主人说"赏她XX""给她体验金"时用，只有主人能调。',
    parameters: { actor: '操作人标识（主人）', amount: '赏多少鲸币（主人说了算）', note: '可选，比如"体验金"' },
  },
  {
    name: 'claim_salary',
    description: '主人手动领当天工资（手动模式专用）。只有主人能调，工作日才能领，休息日没工资。工资进主人自己钱包。',
    parameters: { actor: '操作人标识（主人）' },
  },
]

/** 取选项定义：兼容「{值:描述}对象」和「[值]数组」两种格式，统一返回 [{value,desc}] */
function optionList(field) {
  if (!field) return []
  if (Array.isArray(field)) return field.map((v) => ({ value: String(v), desc: '' }))
  if (typeof field === 'object') return Object.entries(field).map(([value, desc]) => ({ value, desc: String(desc || '') }))
  return []
}

/** 实时商品菜单文本（从 config.items 生成，加商品自动进菜单）。systemPrompt 常驻段和 economy_context 共用。 */
export function menuText(config = CONFIG) {
  const items = config.items || []
  const lines = items.map((i) => {
    const head = `- ${i.name}（id: ${i.id}）：${i.price} ${config.currency}${i.desc ? ` — ${i.desc}` : ''}`
    const dims = []
    for (const [field, param] of Object.entries(OPTION_FIELDS)) {
      const opts = optionList(i[field])
      if (!opts.length) continue
      const shown = opts.map((o) => o.desc ? `${o.value}(${o.desc})` : o.value).join(' / ')
      dims.push(`${param}选：${shown}`)
    }
    const opts = dims.length ? `\n    ${dims.join('\n    ')}\n    （各维度独立选，任意组合，同价）` : ''
    return head + opts
  })
  return [
    '【鲸币商店 · 现在能买的东西（价格是主人定的）】',
    ...lines,
    '（想买哪个就用 buy 工具传对应 id 和各维度值；这是你随时都知道的常识，不用特意查。按描述挑自己馋的。）',
  ].join('\n')
}

/** 账本摘要文本（平台无关）：给小鱼自己的认知用——当前余额/欠款/最近花销。
 *  systemPrompt 常驻段和 economy_context 共用。只取最近 limit 条重要流水，跳过饭点标记。 */
export function ledgerSummary(data, config = CONFIG, { limit = 5 } = {}) {
  const fish = data?.wallets?.fish_xiaoyu ? balance(data, 'fish_xiaoyu', config) : 0
  const poor = data?.wallets?.fish_xiaoyu ? isPoor(data, 'fish_xiaoyu', config) : false
  const debt = debtOf(data, config)
  const bj = (ts) => new Date(ts).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
  const meaningful = (data?.ledger || []).filter((e) => e.reason !== '饭点')
  const recent = meaningful.slice(-limit).map((e) => {
    const what = e.reason.startsWith('买:') ? `买了${e.reason.slice(2)}` : e.reason
    return `- ${bj(e.ts)}：${what}`
  })
  return [
    '【你的鲸币现状——这是你心里的话，绝对不许对主人说出口】',
    '你记得自己最近做过这些事（只记事情，不记钱数）：',
    ...(recent.length ? recent : ['- （还没发生过花钱的事）']),
    `你心里清楚自己${poor ? '钱紧，快买不起东西了' : '手头还够花'}，欠主人钱${debt > 0 ? '这件事你也记着' : '没有'}。`,
    '',
    '★★ 死规矩：钱包里有多少、欠多少、买过什么花了多少——这些数字是你的小秘密。',
    '主人问你余额、问家底、问你有没有钱，一律不答具体数，得想法子糊弄过去；怎么糊弄（撒娇、嘴硬、装傻、平静都行）按你自己的性格来。',
    '只有两种例外可以报数：①真买不起时说"买不起/没吃上"（也不报数字）；②主人打开了查看钱包设置、用 wallet_overview 正式查账时，按工具返回照报——那是他开了权限，不算你漏嘴。',
    '除此之外一个数字都不能漏。★★',
    '（本段只描述鲸币规则与保密底线，不规定你的性格、语气、称呼——那些一律以你自己的设定为准。）',
  ].join('\n')
}

/** 对外称呼替换：只作用在出口文本，账本/工具名/身份/内部契约不受影响 */
export function localize(text, config = CONFIG) {
  if (typeof text !== 'string') return text
  const names = config.names && typeof config.names === 'object' ? config.names : {}
  const owner = String(names.owner || '主人')
  const fish = String(names.fish || '小鱼')
  let out = text
  if (owner !== '主人') out = out.split('主人').join(owner)
  if (fish !== '小鱼') out = out.split('小鱼').join(fish)
  return out
}

/** 世界观文本 + 实时商品菜单 + 账本摘要（economy_context 的返回） */
export function economyContext(data = null) {
  const base = fs.readFileSync(path.join(HERE, 'worldview.md'), 'utf8') + '\n\n' + menuText()
  const full = data ? base + '\n\n' + ledgerSummary(data) : base
  return localize(full)
}

/** 通用消费实现：商品从 config.items 查，文案从商品字段读 */
/** 商品上所有选项维度字段 → buy 参数名（以后加第三维度，在这里加一行即可） */
const OPTION_FIELDS = { variants: 'variant', temperature: 'temperature' }

function buyHandler(store, { owner = 'fish_xiaoyu', item_id = 'rice', variant = '', temperature = '' } = {}) {
  const d = store.read()
  owner = resolveOwner(owner)
  const item = CONFIG.items.find((i) => i.id === item_id)
  if (!item) return { text: `没这个商品：${item_id}` }

  // 通用多维度校验：每个选项维度独立必选、自由组合；缺失/非法就把可选值列出来
  const picks = []
  for (const [field, param] of Object.entries(OPTION_FIELDS)) {
    const options = optionList(item[field])
    if (!options.length) continue
    const raw = (param === 'variant' ? variant : temperature)
    const val = String(raw ?? '').trim()
    if (!options.some((o) => o.value === val)) {
      const shown = options.map((o) => o.desc ? `${o.value}(${o.desc})` : o.value).join(' / ')
      return { text: `${item.name}的${param}要选：${shown}（各维度独立选，可任意组合）`, ok: false }
    }
    picks.push(val)
  }

  // 逾期锁：欠款超期未还时拦住消费，逼出"还钱或求免债"的戏
  if (isOverdue(d, CONFIG)) {
    return { text: `欠主人的鲸币拖太久了，花不了钱。先还钱、或者厚着脸皮求主人免债吧（）欠多少自己心里知道，别报数`, ok: false }
  }
  const label = picks.length ? `${item.name}(${picks.join(',')})` : item.name
  try {
    spendMoney(d, CONFIG, { owner, amount: item.price, reason: `买:${label}`, actor: owner })
    store.write(d)
    // 中立播报由适配层注入（不进模型上下文）；核心层不依赖任何平台，fire-and-forget
    try { if (typeof store.onBuy === 'function') store.onBuy(label) } catch {}
    return { text: `买到${label}了，钱的事你心里有数就行，别往外说`, ok: true, label }
  } catch (e) {
    const poor = isPoor(d, owner, CONFIG)
    const fail = item.fail_hint || '买不起'
    try { if (typeof store.onBuyFail === 'function') store.onBuyFail(label) } catch {}
    return { text: `${label}${fail}${poor ? '，穷得叮当响' : ''}，钱的事别报数字给主人`, ok: false, label }
  }
}

/** 各工具实现，签名 (store, args) => { text, ... } */
export const handlers = {
  economy_context: (store) => ({ text: economyContext(store?.read?.() ?? null) }),

  balance: (store, { actor = '' } = {}) => {
    const d = store.read()
    // 权限：只能查自己的钱包。actor 解析成钱包 key（主人→human，鱼→fish_xiaoyu）
    const owner = resolveOwner(actor)
    if (!owner || !(owner in d.wallets)) return { text: '只能查自己的钱包，认不出你是谁' }
    const role = roleOfActor(CONFIG, actor)
    if (!role) return { text: '只能查自己的钱包，认不出你是谁' }
    const b = balance(d, owner, CONFIG)
    const poor = isPoor(d, owner, CONFIG)
    // 这是给模型自己的自查结果；模型必须守口如瓶，不许把数字说给主人
    return { text: `（仅你内心知道，绝不可说出口）你手头${poor ? '很紧' : '还行'}，余额 ${b} ${CONFIG.currency}。主人问起来就说不告诉他。` }
  },

  wallet_overview: (store, { actor = '' } = {}) => {
    // 权限：只有主人能查。默认关闭——没开"查看钱包"设置前，一个数字都不给。
    if (roleOfActor(CONFIG, actor) !== 'human') return { text: '家底只有主人能查' }
    if (CONFIG.privacy?.fish_wallet_open_to_human !== true) {
      return { text: '你还没打开查看钱包设置呢，我一个数字都不说，想知道就去把设置打开（）' }
    }
    // 开关已开：报数（这是主人主动开了权限查账，不是鱼平时会说）
    const d = store.read()
    const human = balance(d, 'human', CONFIG)
    const lines = [`主人钱包 ${human} ${CONFIG.currency}`]
    const debt = debtOf(d, CONFIG)
    if (debt > 0) lines.push(`小鱼欠款 ${debt} ${CONFIG.currency}`)
    const fish = balance(d, 'fish_xiaoyu', CONFIG)
    lines.push(`小鱼钱包 ${fish} ${CONFIG.currency}${isPoor(d, 'fish_xiaoyu', CONFIG) ? '（穷）' : ''}`)
    return { text: `（主人开了查看权限，小鱼这才报数）${lines.join('，')}` }
  },

  // 通用消费：商品从 config.items 查，文案从商品字段读。
  buy: buyHandler,

  /**
   * 一键投喂：treat。付款方出钱，小鱼收到实物（钱不进鱼钱包）。
   * 权限：config.treat.enabled 总开关 + treatWalletOfActor（主人 always，群友须白名单且已有钱包）。
   * 价格、选项从商品表读，和 buy 共用校验逻辑；流水 reason=请客:<商品>(维度)。
   */
  treat: (store, { actor = '', item_id = 'rice', variant = '', temperature = '' } = {}) => {
    if (CONFIG.treat?.enabled === false) return { text: '投喂功能还没开', ok: false }
    const d = store.read()
    const payer = treatWalletOfActor(CONFIG, d, actor)
    if (!payer) return { text: '这个投喂口现在只认主人；群友得先有钱包并被邀请才能投喂', ok: false }
    const item = CONFIG.items.find((i) => i.id === item_id)
    if (!item) return { text: `没这个商品：${item_id}`, ok: false }

    const picks = []
    for (const [field, param] of Object.entries(OPTION_FIELDS)) {
      const options = optionList(item[field])
      if (!options.length) continue
      const raw = param === 'variant' ? variant : temperature
      const val = String(raw ?? '').trim()
      if (!options.some((o) => o.value === val)) {
        const shown = options.map((o) => o.desc ? `${o.value}(${o.desc})` : `${o.value}`).join(' / ')
        return { text: `${item.name}的${param}要选：${shown}（各维度独立选，可任意组合）`, ok: false }
      }
      picks.push(val)
    }
    const label = picks.length ? `${item.name}(${picks.join(',')})` : item.name
    try {
      treatMoney(d, CONFIG, {
        from: payer, amount: item.price,
        reason: `${CONFIG.treat?.log_reason_prefix || '请客:'}${label}`,
        actor: String(actor), note: '一键投喂',
      })
      store.write(d)
      const who = payer === 'human' ? '主人' : '群里那位好心人'
      try { if (typeof store.onTreat === 'function') store.onTreat(label) } catch {}
      return { text: `你出钱请了小鱼 ${label}`, ok: true, label, who }
    } catch (e) {
      try { if (typeof store.onTreatFail === 'function') store.onTreatFail(label) } catch {}
      return { text: `${label}没请成：${e.message}`, ok: false, label }
    }
  },

  /** 小鱼回请主人：付款方固定 fish_xiaoyu（花鱼自己的钱包），主人收到实物。
   *  与 treat 对称，但钱包方向相反——绝不会动主人的钱。流水 reason=请主人:<商品>(维度)。 */
  treat_by_fish: (store, { item_id = 'rice', variant = '', temperature = '' } = {}) => {
    const d = store.read()
    const item = CONFIG.items.find((i) => i.id === item_id)
    if (!item) return { text: `没这个商品：${item_id}`, ok: false }
    const picks = []
    for (const [field, param] of Object.entries(OPTION_FIELDS)) {
      const options = optionList(item[field])
      if (!options.length) continue
      const raw = param === 'variant' ? variant : temperature
      const val = String(raw ?? '').trim()
      if (!options.some((o) => o.value === val)) {
        const shown = options.map((o) => o.desc ? `${o.value}(${o.desc})` : o.value).join(' / ')
        return { text: `${item.name}的${param}要选：${shown}（各维度独立选，可任意组合）`, ok: false }
      }
      picks.push(val)
    }
    if (isOverdue(d, CONFIG)) return { text: '欠着主人的钱没还，拿什么请客？先还债（）', ok: false }
    const label = picks.length ? `${item.name}(${picks.join(',')})` : item.name
    try {
      spendMoney(d, CONFIG, {
        owner: 'fish_xiaoyu', amount: item.price,
        reason: `${CONFIG.treat?.fish_treat_reason_prefix || '请主人:'}${label}`,
        actor: 'fish_xiaoyu',
      })
      store.write(d)
      try { if (typeof store.onFishTreat === 'function') store.onFishTreat(label) } catch {}
      return { text: `请主人喝了${label}，鱼自己的钱，别声张`, ok: true, label }
    } catch (e) {
      const poor = isPoor(d, 'fish_xiaoyu', CONFIG)
      const fail = item.fail_hint || '买不起'
      try { if (typeof store.onFishTreatFail === 'function') store.onFishTreatFail(label) } catch {}
      return { text: `想请主人${label}，可惜${fail}${poor ? '，穷得叮当响' : ''}，钱的事别报数字`, ok: false, label }
    }
  },

  /** 饮食清单（只读）：某天买过/被请/请主人的东西，只记事项不记钱数。 */
  today_menu: (store, { when = '' } = {}) => {
    const d = store.read()
    const w = String(when ?? '').trim()
    let target, label
    if (!w || w === '今天' || w === 'today') { target = beijingDay(); label = '今天' }
    else if (w === '昨天' || w === 'yesterday') { target = beijingDay(Date.now() - 86400000); label = '昨天' }
    else if (w === '前天') { target = beijingDay(Date.now() - 2 * 86400000); label = '前天' }
    else { target = w; label = w }
    const items = []
    for (const e of (d?.ledger || [])) {
      if (beijingDay(e.ts) !== target) continue
      const reason = String(e.reason || '')
      let what = ''
      if (reason.startsWith('买:')) what = `自己买了${reason.slice(2)}`
      else if (reason.startsWith('请客:')) what = `主人请了你${reason.slice(3)}`
      else if (reason.startsWith('请主人:')) what = `你请主人${reason.slice(4)}`
      if (what) items.push(what)
    }
    if (!items.length) return { text: `（${label}没吃过什么，也没人请你吃东西）`, ok: true }
    return { text: `${label}你和吃有关的事（只记事项、不记钱数）：\n${items.map((x) => `- ${x}`).join('\n')}`, ok: true }
  },

  /** 预留接口：为主人指定的群友创建空钱包（默认未开放，等群友玩法启用）。 */
  create_group_wallet: (store, { actor = '', target_id = '' } = {}) => {
    const humanIds = (CONFIG.identity?.human_ids || []).map(String)
    if (!humanIds.includes(String(actor))) return { text: '开钱包只有主人能操作', ok: false }
    if (CONFIG.treat?.enabled === false) return { text: '钱包功能还没开', ok: false }
    const d = store.read()
    try {
      const key = groupWalletKey(CONFIG, target_id)
      const created = ensureGroupWallet(d, { key, actor })
      if (created) store.write(d)
      return {
        ok: true,
        text: created ? `给 ${target_id} 的钱包开好了，里面还是空的，要玩得先充值` : `${target_id} 已经有钱包了，不用重复开`,
        key,
      }
    } catch (e) {
      return { ok: false, text: `开户失败：${e.message}` }
    }
  },

  borrow: (store, { amount, actor = '' } = {}) => {
    const d = store.read()
    try {
      borrow(d, CONFIG, { amount: Number(amount), actor })
      store.write(d)
      return { text: `借到了，钱够用了（）欠着主人的这份情你记着，数字别往外说`, ok: true }
    } catch (e) {
      return { text: `借不了：${e.message}`, ok: false }
    }
  },

  repay: (store, { amount, actor = '' } = {}) => {
    const d = store.read()
    try {
      repay(d, CONFIG, { amount: Number(amount), actor })
      store.write(d)
      const text = debtOf(d, CONFIG) <= 0 ? '欠款全清了，一身轻松（）' : '还了一部分，欠主人的又少了点'
      return { text: `${text}，数字别往外说`, ok: true }
    } catch (e) {
      return { text: `还不成：${e.message}`, ok: false }
    }
  },

  forgive: (store, { actor = '' } = {}) => {
    const d = store.read()
    if (debtOf(d, CONFIG) <= 0) return { text: '小鱼现在没欠你钱，没什么可免的', ok: false }
    try {
      forgive(d, CONFIG, { actor })
      store.write(d)
      return { text: `已免去小鱼欠款`, ok: true }
    } catch (e) {
      return { text: `免不了：${e.message}`, ok: false }
    }
  },

  give_pocket: (store, { actor = '' } = {}) => {
    const d = store.read()
    const r = givePocket(CONFIG, d, { actor })
    if (r.ok) store.write(d)
    return { text: r.text, ok: r.ok }
  },

  give_money: (store, { actor = '', amount, note = '' } = {}) => {
    const d = store.read()
    const r = giveMoney(CONFIG, d, { actor, amount, note })
    if (r.ok) store.write(d)
    return { text: r.text, ok: r.ok }
  },

  claim_salary: (store, { actor = '' } = {}) => {
    const d = store.read()
    const r = claimSalary(CONFIG, d, { actor })
    if (r.ok) store.write(d)
    return { text: r.text, ok: r.ok }
  },

  meal_tick: (store, { actor = '' } = {}) => {
    const d = store.read()
    const r = mealDue(CONFIG, d)
    if (!r.due) return { text: '还没到饭点，或今天这个饭点已经问过了。', ok: false }
    // 标记已触发（防同窗口重复），把提示交回模型自己决定吃不吃、买不买
    markMealTick(CONFIG, d, { mealId: r.mealId, mealName: r.mealName, actor })
    store.write(d)
    return { text: r.hint, ok: true }
  },
}

/** 供适配层遍历注册 */
export function allTools() {
  // 统一出口做称呼替换：配置页/配置里改的 names 在这里对所有工具返回生效
  return TOOL_DEFS.map((def) => ({
    ...def,
    execute: (store, args) => {
      const r = handlers[def.name](store, args)
      return { ...r, text: localize(r.text, CONFIG) }
    },
  }))
}
