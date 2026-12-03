/**
 * fish-economy —— 可移植鲸币经济系统 / DSH(Cordis) 适配层
 *
 * 分层：
 *   1. worldview.md / config.json / ledger.schema.md / tools.contract.md  平台无关
 *   2. ledger.mjs / tools.mjs / identity.mjs  平台无关核心
 *   3. index.js（本文件）+ client.js + cordis.patch.yml  DSH 适配 —— 别家平台重写这一层
 *
 * 配置来源（不改包内 config.json，本机是线上软链）：
 *   包内 config.json（出厂默认）  ←  宿主数据目录 settings.json（设置页写入）覆盖
 *   设置页写 settings.json 后重载插件生效。
 * 账本文件路径：环境变量 FISH_ECONOMY_LEDGER → {DSH_HOME}/economy.json → 包目录（开发用）。
 * 绝不硬编码任何本机绝对路径。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { makeStore, allTools, menuText, ledgerSummary, localize, CONFIG } from './tools.mjs'
import { loadConfig } from './ledger.mjs'
import { settleDaily } from './identity.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const SETTINGS_DIR = path.join(HOME, 'fish-economy')
const SETTINGS_FILE = path.join(SETTINGS_DIR, 'settings.json')
const CONFIG_FILE = path.join(HERE, 'config.json')

/** 占位/示例假号：出现在这些 ID 上就说明还没改成使用者自己的，配置页要醒目提示 */
const PLACEHOLDER_IDS = new Set(['1000000001', '1000000002', '123456789', '987654321', '999999', '888888', '111', '222'])
const isPlaceholder = (id) => PLACEHOLDER_IDS.has(String(id ?? '').trim())

export const name = 'fish-economy'
// webServer 是可选服务：qq 等 profile 没有它，硬声明 inject 会让插件卡在 pending、
// 工具全部注册不上。运行时用 ctx.get('webServer') 软取，取不到只跳过设置页 API。
export const inject = ['tools', 'systemPrompt']

const CHECK_EVERY_MS = 60 * 60 * 1000 // 每小时查一次跨天

/** 解析账本路径模板：{DSH_HOME} 占位符 / ~ / 绝对路径 / 相对包目录。可移植核心。 */
export function resolveLedgerPath(fileTemplate, configPath = HERE) {
  let p = String(fileTemplate || '').trim()
  if (!p) p = '{DSH_HOME}/economy.json'
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  p = p.replace(/\{DSH_HOME\}/g, dshHome)
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) {
    p = path.join(os.homedir(), p.slice(2))
  }
  return path.isAbsolute(p) ? p : path.resolve(configPath, p)
}

/* ------------------------- 设置页配置（独立 settings.json） ------------------------- */

/** 设置页对外暴露的默认项，对齐 AstrBot 版 _conf_schema.json 的可改项 */
export const settingsDefaults = {
  human_ids: [],            // 数组；空 = 沿用包内 config.json 的出厂值
  fish_ids_text: '',        // "ID:fish_xiaoyu,ID2:..."；空 = 沿用出厂值
  auto_settle: true,
  meals_enabled: false,
  broadcast_enabled: true,
  owner_name: '主人',
  fish_name: '小鱼',
  wallet_open: false,
  salary_per_day: 100,
  pocket_per_day: 30,
  borrow_cap_days: 3,
  overdue_lock_days: 3,
  poor_threshold: 10,
}

function readSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'))
    return { ...settingsDefaults, ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) }
  } catch {
    return { ...settingsDefaults }
  }
}

function writeSettings(obj) {
  fs.mkdirSync(SETTINGS_DIR, { recursive: true })
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(obj, null, 2) + '\n', 'utf8')
  return obj
}

/** 前端表单值 → 磁盘设置（human_idsText / fish_idsText 拆成结构） */
function fromForm(form) {
  const base = { ...settingsDefaults }
  const pick = ['human_ids', 'auto_settle', 'meals_enabled', 'broadcast_enabled', 'owner_name', 'fish_name',
    'wallet_open', 'salary_per_day', 'pocket_per_day', 'borrow_cap_days', 'overdue_lock_days', 'poor_threshold']
  for (const k of pick) if (k in form) base[k] = form[k]
  // 逗号分隔的文本 → 数组 / 映射
  const ids = String(form.human_idsText ?? '').split(/[,，]/).map((s) => s.trim()).filter(Boolean)
  if (ids.length) base.human_ids = ids
  const fish = {}
  for (const pair of String(form.fish_idsText ?? '').split(/[,，]/)) {
    const [id, key] = pair.split(':').map((s) => s?.trim())
    if (id && key) fish[id] = key
  }
  base.fish_ids_text = Object.keys(fish).length
    ? Object.entries(fish).map(([id, key]) => `${id}:${key}`).join(',') : ''
  base._fish_ids = fish
  return base
}

/** 当前生效的身份：settings 覆盖 config.json 出厂值；供配置页显示"真实生效的 ID"。
 *  这样一打开设置页就能看到现在是假号还是真号，不用翻配置文件。 */
export function effectiveIdentity(settings = readSettings()) {
  let base
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
    base = raw?.identity || {}
  } catch { base = {} }
  const human = (Array.isArray(settings.human_ids) && settings.human_ids.length)
    ? settings.human_ids : (Array.isArray(base.human_ids) ? base.human_ids : [])
  const fish = (settings._fish_ids && Object.keys(settings._fish_ids).length)
    ? settings._fish_ids : (base.fish_ids && typeof base.fish_ids === 'object' ? base.fish_ids : {})
  return {
    human_ids: human,
    fish_ids: fish,
    humanIsPlaceholder: human.length === 0 || human.some(isPlaceholder),
    fishIsPlaceholder: Object.keys(fish).length === 0 || Object.keys(fish).some(isPlaceholder),
  }
}

/** 磁盘设置 → 前端表单值。身份输入框回退到"当前生效值"，让占位假号在界面上可见。 */
function toForm(settings) {
  const s = { ...settingsDefaults, ...settings }
  const eff = effectiveIdentity(s)
  return {
    ...s,
    human_idsText: (Array.isArray(s.human_ids) && s.human_ids.length ? s.human_ids : eff.human_ids).join(','),
    fish_idsText: s.fish_ids_text || Object.entries(eff.fish_ids).map(([id, key]) => `${id}:${key}`).join(','),
    identity: {
      humanIsPlaceholder: eff.humanIsPlaceholder,
      fishIsPlaceholder: eff.fishIsPlaceholder,
    },
  }
}

/** 把设置覆盖到出厂 config 上（核心代码零改动，只在适配层合并）。
 *  关键：tools.mjs 的工具内部读的是模块顶层 CONFIG（同一对象引用），
 *  所以要原地 mutate CONFIG，设置页改的称呼/额度/隐私才会被工具执行读到。
 *  CONFIG 本来就是导出给"自测临时改开关"用的，适配层原地覆盖是合法用法。 */
function applySettings(base, s) {
  const cfg = base
  const applyTo = (target) => {
    if (Array.isArray(s.human_ids) && s.human_ids.length) target.identity = { ...target.identity, human_ids: s.human_ids }
    const fish = s._fish_ids || {}
    if (Object.keys(fish).length) target.identity = { ...target.identity, fish_ids: fish }
    target.names = { ...target.names, owner: s.owner_name, fish: s.fish_name }
    target.privacy = { ...target.privacy, fish_wallet_open_to_human: !!s.wallet_open }
    target.income = {
      ...target.income,
      salary_per_day: s.salary_per_day,
      pocket_per_day: s.pocket_per_day,
      meals_enabled: !!s.meals_enabled,
    }
    target.limits = {
      ...target.limits,
      borrow_cap_days: s.borrow_cap_days,
      overdue_lock_days: s.overdue_lock_days,
      poor_threshold: s.poor_threshold,
    }
    target.broadcast = { ...target.broadcast, enabled: !!s.broadcast_enabled }
    target._auto_settle = !!s.auto_settle
  }
  applyTo(cfg)
  applyTo(CONFIG) // 原地改写工具引用，设置页对所有工具生效
  return cfg
}

/* ----------------------------------- HTTP API ----------------------------------- */

function registerApi(ctx) {
  const off = []
  // Cordis 的 ctx.get() 拿未 inject 的服务会抛异常，必须 try/catch 包住。
  // 没有 webServer（如 qq profile）就跳过设置页 API，工具照常注册。
  let webServer
  try { webServer = ctx.webServer ?? ctx.get('webServer') } catch {}
  if (!webServer?.register) return off
  const send = (res, code, body) => {
    try {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    } catch {}
  }
  const readBody = async (req) => {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 65536) throw new Error('请求体太大')
      chunks.push(chunk)
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim()
    if (!raw) return {}
    const obj = JSON.parse(raw)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('请求体必须是对象')
    return obj
  }
  const route = (suffix, method, handler) => {
    const dispose = webServer.register({
      kind: 'exact',
      path: `/fish-economy/${suffix}`,
      handler: async (req, res) => {
        if ((req.method ?? 'GET').toUpperCase() !== method) return send(res, 405, { ok: false, error: '方法不允许' })
        try {
          const input = method === 'POST' ? await readBody(req) : {}
          const result = await handler(input, req)
          send(res, 200, { ok: true, ...(result ?? {}) })
        } catch (e) {
          send(res, 400, { ok: false, error: String(e?.message ?? e).slice(0, 300) })
        }
      },
    })
    if (typeof dispose === 'function') off.push(dispose)
    return dispose
  }
  route('state', 'GET', () => ({
    settings: toForm(readSettings()),
    settingsFile: SETTINGS_FILE,
  }))
  route('settings', 'POST', (input) => {
    const next = input.reset === true ? { ...settingsDefaults } : fromForm(input.settings ?? {})
    return { settings: toForm(writeSettings(next)) }
  })
  return off
}

/* -------------------------------------- 主体 -------------------------------------- */

export function apply(ctx) {
  const settings = readSettings()
  const config = applySettings(loadConfig(path.join(HERE, 'config.json')), settings)
  const ledgerFile = process.env.FISH_ECONOMY_LEDGER
    || resolveLedgerPath(config.ledger?.file, HERE)
  const store = makeStore(ledgerFile)
  const log = (m) => ctx.logger?.info?.(`[fish-economy] ${m}`)
  const schema = { type: 'object' }

  // 购买播报：适配层注入 OneBot 发送回调（核心层保持平台无关）。
  // 只在本机 config 填了 sendApi + ownerId 时才注入；fire-and-forget，不进模型上下文。
  const bc = config.broadcast || {}
  if (bc.enabled !== false && bc.sendApi && bc.ownerId) {
    const send = (text) => {
      try {
        fetch(String(bc.sendApi).replace(/\/$/, '') + '/send_private_msg', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(bc.token ? { Authorization: 'Bearer ' + bc.token } : {}) },
          body: JSON.stringify({ user_id: Number(bc.ownerId), message: text }),
        }).catch(() => {})
      } catch {}
    }
    const tmplOf = (kind) => bc[{ buy: 'buy_text', treat: 'treat_text', fish_treat: 'fish_treat_text' }[kind] || 'buy_text']
    const fmt = (kind, label) => localize(String(tmplOf(kind) || '{label}').replace('{label}', label), config)
    const failTmplOf = (kind) => bc[{ buy: 'buy_fail_text', treat: 'treat_fail_text', fish_treat: 'fish_treat_fail_text' }[kind] || 'buy_fail_text']
    const who = String(config.names?.fish || '小鱼')
    const fmtFail = (kind, label) => {
      const t = failTmplOf(kind)
      if (!t) return null
      return localize(String(t).replace('{name}', who).replace('{label}', label || ''), config)
    }
    store.onBuy = (label) => send(fmt('buy', label))
    store.onTreat = (label) => send(fmt('treat', label))
    store.onFishTreat = (label) => send(fmt('fish_treat', label))
    store.onBuyFail = (label) => { const t = fmtFail('buy', label); if (t) send(t) }
    store.onTreatFail = (label) => { const t = fmtFail('treat', label); if (t) send(t) }
    store.onFishTreatFail = (label) => { const t = fmtFail('fish_treat', label); if (t) send(t) }
    log('broadcast enabled (buy/treat/fish_treat ok+fail -> owner)')
  }

  for (const tool of allTools()) {
    const parameters = Object.keys(tool.parameters).length
      ? { type: 'object', properties: Object.fromEntries(
          Object.entries(tool.parameters).map(([k, desc]) => [k, { type: 'string', description: desc }]),
        ), additionalProperties: true }
      : schema
    ctx.tools.register({
      name: tool.name,
      description: tool.description,
      parameters,
      output: {
        schema: { type: 'object', properties: { text: { type: 'string' } } },
        render: (args, v) => [{ type: 'text', text: String(v?.text ?? '') }],
      },
      execute: async (args) => tool.execute(store, args ?? {}),
    })
  }
  log(`registered ${allTools().length} tools, ledger=${ledgerFile}`)

  // 主动同步商品菜单：注册常驻 systemPrompt 段，每轮对话自动带上，不靠模型主动调工具。
  if (ctx.systemPrompt?.section) {
    const dispose = ctx.systemPrompt.section({
      name: 'fish-economy:menu',
      order: 10530,
      interpolate: false,
      text: () => localize(menuText(config), config),
    })
    if (typeof dispose === 'function' && ctx.on) {
      try { ctx.on('dispose', dispose) } catch {}
    }
    const disposeLedger = ctx.systemPrompt.section({
      name: 'fish-economy:ledger',
      order: 10531,
      interpolate: false,
      text: () => {
        try { return localize(ledgerSummary(store.read(), config), config) } catch { return '' }
      },
    })
    if (typeof disposeLedger === 'function' && ctx.on) {
      try { ctx.on('dispose', disposeLedger) } catch {}
    }
    log('systemPrompt menu + ledger sections registered (always-on)')
  } else {
    log('systemPrompt service unavailable; menu/ledger only via economy_context tool')
  }

  // 每日结算：启动即结算一次，之后每小时查跨天。账本按 settleDay 去重。
  const runSettle = () => {
    if (config._auto_settle === false) return // 设置页关了自动结算
    try {
      const d = store.read()
      const r = settleDaily(config, d)
      if (r.settled) {
        store.write(d)
        log(`daily settle ${r.day}: +${r.entries.map((e) => `${e.amount / config.ledger.scale}`).join(', ')}`)
      } else {
        log(`daily settle ${r.day}: already done, skip`)
      }
    } catch (e) {
      ctx.logger?.warn?.(`[fish-economy] daily settle failed: ${e?.message ?? e}`)
    }
  }
  runSettle()
  const timer = setInterval(runSettle, CHECK_EVERY_MS)
  if (timer.unref) timer.unref()

  // 设置页 HTTP API
  const apiOff = registerApi(ctx)
  if (apiOff.length) log(`settings API registered (${apiOff.length} routes)`)

  // Cordis 支持 dispose 钩子时清理
  if (ctx.on && typeof ctx.on === 'function') {
    try { ctx.on('dispose', () => {
      clearInterval(timer)
      for (const off of apiOff) { try { off?.() } catch {} }
    }) } catch {}
  }
}
