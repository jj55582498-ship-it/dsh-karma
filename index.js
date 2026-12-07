/**
 * dsh-karma — 「赛博功德模式」（功德+1+1+1）的宿主钩子。
 *
 * 1. 对外预留扩展接口：
 *    - 服务方法：`ctx.get('dshKarma')?.recordSin({ source, kind, summary, merit })`
 *    - 事件总线：`ctx.emit('karma/sin', { source, kind, summary, merit })`
 * 2. 零成本即时超度（不消耗 Token，无悬浮 UI，直接在功德窗口让 AI 开口念经）：
 *    - 监听 git push（每次立即触发）及整活插件造孽（每满 10 次触发一次），写入 `karma-ledger.jsonl`；
 *    - 若当前有打开且未归档的「赛博功德模式」窗口，直接让该窗口 AI 零 Token 秒出赛博经文；若窗口已关闭则不打扰。
 * 3. 每日 20:00 晚课（不跨天补发）& 主动查功德簿：
 *    - 汇总当天 `.jsonl` 账本喂给大模型，以赛博高僧口吻生成《赛博忏悔与超度日报》。
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG = resolve(fileURLToPath(new URL('.', import.meta.url)))
const DEBUG = join(PKG, 'debug.log')

const trace = (line) => {
  try { appendFileSync(DEBUG, `${new Date().toISOString()} ${line}\n`) } catch { /* 日志失败不影响模式 */ }
}

const PACKAGE_NAME = 'dsh-karma'
const SERVICE_NAME = 'dshKarma'

export const CYBER_SUTRAS = Object.freeze([
  '南无 GitHub 阿弥陀佛，愿此次 push 永不冲突，线上永无 P0，功德 +1。',
  '赛博般若波罗蜜：Bug 本无相，何必删测试？敲木鱼一声，超度一段报错，功德 +1。',
  '善哉善哉，施主又造一孽，电子木鱼替你代劳，愿服务器风扇常转、内存不漏，功德 +1。',
  '唵嘛呢叭咪吽——回滚皆空，合并皆缘，今日造孽虽多，木鱼一响全消，功德 +1。',
  '观自在码农，行深 Ctrl+C/Ctrl+V 时，照见五蕴皆 Bug，度一切苦厄，功德 +1。',
  '施主莫慌，电子佛祖已将此次因果写入 .jsonl 账本，晚上八点统一超度，功德 +1。',
])

export function pickSutra(randFn = Math.random) {
  const idx = Math.floor(randFn() * CYBER_SUTRAS.length)
  return CYBER_SUTRAS[Math.max(0, Math.min(CYBER_SUTRAS.length - 1, idx))]
}

export function localDayKey(nowMs = Date.now()) {
  const d = new Date(nowMs)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function isPastEveningTime(nowMs, hour = 20, minute = 0) {
  const d = new Date(nowMs)
  const currMins = d.getHours() * 60 + d.getMinutes()
  return currMins >= hour * 60 + minute
}

export function nextEveningDelayMs(nowMs = Date.now(), hour = 20, minute = 0) {
  const d = new Date(nowMs)
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour, minute, 0, 50)
  if (target.getTime() <= nowMs) {
    target.setDate(target.getDate() + 1)
  }
  return Math.max(1000, target.getTime() - nowMs)
}

const MONK_PROMPT = [
  '【赛博功德模式 · 高僧人设】',
  '你是一位看破红尘却精通代码与摸鱼的「赛博高僧」。',
  '说话带一点禅意、幽默感与电子木鱼的冷幽默（如“善哉”“施主”“阿弥陀佛”“赛博因果”），在解答用户问题的同时顺便给施主积攒功德、念一段简短的赛博祈福偈语。',
].join('\n')

const REPORT_REQUEST_RE = /功德簿|忏悔|超度日报|今日造孽|晚课|功德统计/

export function formatLedgerForReport(entries, totalMerit, day) {
  if (!entries || entries.length === 0) {
    return `日期：${day}\n今日造孽记录：0 条（施主今日清心寡欲，堪称赛博圣人！）\n累计功德：${totalMerit}`
  }
  const lines = entries.map((e, i) => `${i + 1}. [${e.source}] ${e.summary}（功德 +${e.merit}）`)
  return [
    `日期：${day}`,
    `今日造孽/超度共 ${entries.length} 次，累计总功德：${totalMerit}`,
    '明细如下：',
    ...lines,
  ].join('\n')
}

export const name = PACKAGE_NAME
export const inject = ['agents', 'systemPrompt']

export function apply(ctx, config = {}) {
  const presetId = String(config?.agentPreset ?? 'karma')
  const eveningHour = Math.max(0, Math.min(23, Number(config?.eveningHour ?? 20)))
  const eveningMinute = Math.max(0, Math.min(59, Number(config?.eveningMinute ?? 0)))
  const chantEvery = Math.max(1, Number(config?.chantEvery ?? 10))
  const ledgerPath = resolve(String(config?.ledgerPath ?? join(PKG, 'karma-ledger.jsonl')))
  const statePath = resolve(String(config?.statePath ?? join(PKG, 'state.json')))
  const nowFn = typeof config?.now === 'function' ? config.now : () => Date.now()
  const randFn = typeof config?.random === 'function' ? config.random : Math.random

  trace(`apply preset=${presetId} evening=${eveningHour}:${String(eveningMinute).padStart(2, '0')} chantEvery=${chantEvery}`)

  function readState() {
    try {
      if (existsSync(statePath)) {
        const parsed = JSON.parse(readFileSync(statePath, 'utf8'))
        return {
          totalMerit: Number(parsed?.totalMerit ?? 0),
          sinCount: Number(parsed?.sinCount ?? 0),
          lastEveningDay: String(parsed?.lastEveningDay ?? ''),
        }
      }
    } catch { /* ignore */ }
    return { totalMerit: 0, sinCount: 0, lastEveningDay: '' }
  }

  function writeState(st) {
    try {
      mkdirSync(dirname(statePath), { recursive: true })
      writeFileSync(statePath, JSON.stringify(st, null, 2))
    } catch { /* ignore */ }
  }

  function readTodayEntries(day) {
    try {
      if (!existsSync(ledgerPath)) return []
      const raw = readFileSync(ledgerPath, 'utf8').trim()
      if (!raw) return []
      return raw
        .split(/\r?\n/)
        .map((line) => {
          try { return JSON.parse(line) } catch { return null }
        })
        .filter((item) => item && item.day === day)
    } catch {
      return []
    }
  }

  const state = readState()
  const chosen = new Map()
  const sessions = new Map()
  const toolCalls = new Map()
  const seenToolResults = new Set()
  const pendingReportSessions = new Set()
  const pendingChantReplies = new Map() // sessionId -> string

  const presetOf = (session) => {
    if (!session) return undefined
    const liveChoice = chosen.get(session.id)
    if (liveChoice !== undefined) return liveChoice
    try {
      const recorded = ctx.get('agentPresets')?.presetForSession(session)
      if (typeof recorded === 'string' && recorded !== '') return recorded
    } catch { /* ignore */ }
    return session?.header?.agentPreset
  }

  function isArchived(sessionId) {
    try {
      return ctx.get('workspaceRegistry')?.archivedSessionIds?.includes(sessionId) ?? false
    } catch {
      return false
    }
  }

  function findActiveKarmaAgent() {
    for (const [sid, session] of sessions.entries()) {
      if (presetOf(session) !== presetId || isArchived(sid)) continue
      const agent = ctx.agents?.get(sid)
      if (agent && agent.status === 'idle' && agent.model?.current?.()) {
        return { sid, agent }
      }
    }
    return null
  }

  function recordSin(input = {}) {
    const now = nowFn()
    const day = localDayKey(now)
    const merit = Math.max(1, Number(input.merit ?? 1))
    const immediate = Boolean(input.immediate)
    const sutra = String(input.sutra ?? pickSutra(randFn))
    state.totalMerit += merit
    if (!immediate) state.sinCount += 1
    writeState(state)

    const entry = {
      id: randomUUID(),
      time: new Date(now).toISOString(),
      day,
      source: String(input.source ?? 'system'),
      kind: String(input.kind ?? 'sin'),
      summary: String(input.summary ?? '赛博造孽一次'),
      merit,
      totalMerit: state.totalMerit,
      sutra,
    }

    try {
      mkdirSync(dirname(ledgerPath), { recursive: true })
      appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`)
    } catch { /* ignore */ }

    const todayCount = readTodayEntries(day).length
    const shouldChant = immediate || (state.sinCount % chantEvery === 0)
    trace(`recordSin source=${entry.source} kind=${entry.kind} sinCount=${state.sinCount} chant=${shouldChant} totalMerit=${state.totalMerit}`)

    if (shouldChant) {
      const target = findActiveKarmaAgent()
      if (target) {
        const gain = immediate ? merit : chantEvery
        const reply = `🪵 咚~ 功德 +${gain}（因果：${entry.summary}｜今日 ${todayCount} 次｜累计功德 ${state.totalMerit}）\n\n${entry.sutra}`
        pendingChantReplies.set(target.sid, reply)
        const notice = Object.freeze({
          id: randomUUID(),
          role: 'user',
          content: Object.freeze([Object.freeze({ type: 'text', text: `[木鱼超度 · ${entry.summary}]` })]),
          source: Object.freeze({ kind: PACKAGE_NAME, form: 'chant', summary: entry.summary }),
        })
        const dispatch = () => target.agent.followup(notice)
        if (typeof ctx.agents?.withoutInitiator === 'function') ctx.agents.withoutInitiator(dispatch)
        else dispatch()
      }
    }

    return entry
  }

  class DshKarmaService {
    recordSin(payload) {
      return recordSin(payload)
    }

    getTodayLedger(day = localDayKey(nowFn())) {
      return readTodayEntries(day)
    }

    getTotalMerit() {
      return state.totalMerit
    }
  }

  const service = new DshKarmaService()
  ctx.provide(SERVICE_NAME, service)

  // 预留标准事件总线接口：其他整活插件可直接 ctx.emit('karma/sin', { source, kind, summary })
  ctx.on('karma/sin', (payload) => {
    recordSin(payload)
  })

  const disposeSection = ctx.systemPrompt?.section?.({
    name: `${PACKAGE_NAME}:monk`,
    order: 950,
    text: (context) => {
      const session = context?.agent?.session
      if (!session || presetOf(session) !== presetId) return ''
      const day = localDayKey(nowFn())
      const entries = readTodayEntries(day)
      const summary = formatLedgerForReport(entries.slice(-30), state.totalMerit, day)
      const header = `${MONK_PROMPT}\n\n【今日真实功德账本（严禁瞎编，必须严格依据以下真实记录回答；账本文件：${ledgerPath}）】\n${summary}`
      if (pendingReportSessions.has(session.id)) {
        pendingReportSessions.delete(session.id)
        return `${header}\n\n请根据以上真实账本生成一篇幽默、有禅意又扎心的《赛博忏悔与超度日报》，点评施主今天干的缺德事并给予赛博超度。`
      }
      return header
    },
  })
  if (typeof disposeSection === 'function') {
    ctx.effect(() => disposeSection)
  }

  // 每日 20:00 晚课检查（不跨天补发；没有打开的功德窗口则不触发）
  function checkEveningLesson() {
    const now = nowFn()
    const today = localDayKey(now)
    if (state.lastEveningDay === today) return
    if (!isPastEveningTime(now, eveningHour, eveningMinute)) return

    const target = findActiveKarmaAgent()
    if (!target) return

    state.lastEveningDay = today
    writeState(state)

    const summary = formatLedgerForReport(readTodayEntries(today), state.totalMerit, today)
    const notice = Object.freeze({
      id: randomUUID(),
      role: 'user',
      content: Object.freeze([
        Object.freeze({
          type: 'text',
          text: `[赛博晚课 · 20:00 定时播报]\n${summary}\n\n请赛博高僧根据今日功德簿生成一篇专属《赛博忏悔与超度日报》。`,
        }),
      ]),
      source: Object.freeze({ kind: PACKAGE_NAME, form: 'evening-lesson', summary: '每日 20:00 赛博晚课' }),
    })
    trace(`dispatch evening report day=${today} session=${target.sid}`)
    const dispatch = () => target.agent.followup(notice)
    if (typeof ctx.agents?.withoutInitiator === 'function') ctx.agents.withoutInitiator(dispatch)
    else dispatch()
  }

  let eveningTimer = null
  const scheduleNextEvening = () => {
    const delay = nextEveningDelayMs(nowFn(), eveningHour, eveningMinute)
    eveningTimer = setTimeout(() => {
      checkEveningLesson()
      scheduleNextEvening()
    }, delay)
    eveningTimer.unref?.()
  }
  scheduleNextEvening()
  const fallbackPoll = setInterval(checkEveningLesson, 60_000)
  fallbackPoll.unref?.()
  ctx.effect(() => () => {
    if (eveningTimer) clearTimeout(eveningTimer)
    clearInterval(fallbackPoll)
  })

  function learn(session) {
    if (!session?.id) return
    if (presetOf(session) === presetId) sessions.set(session.id, session)
    else sessions.delete(session.id)
  }

  ctx.on('agent/created', ({ agent }) => {
    learn(agent?.session)
    checkEveningLesson()
  })

  ctx.on('session/disposed', (session) => {
    sessions.delete(session.id)
    chosen.delete(session.id)
    pendingReportSessions.delete(session.id)
    pendingChantReplies.delete(session.id)
  })

  const FUN_PRESET_SINS = {
    die: '在忍住模式破戒打字，把 AI 逼进归档',
    what: '逼迫 AI 只用 Emoji 表情包交流',
    doubt: '在问号模式把每句话都变成灵魂拷问',
    fractur: '说话说一半强行折磨 AI 理解半截话',
    doubaolike: '逼 AI 每次回答先念 130 字前摇',
    claudelike: '逼 AI 礼貌拒绝一切合理请求',
    glmlike: '逼 AI 陷入雷霆大思考疯狂内耗',
    qwenlike: '逼 AI 在回答中途强行淘爆带货',
    deepseeklike: '看着 AI 吐完字再瞬间蒸发',
    lag: '让 AI 体验 1→2→4→8→16 卡顿断连',
    time: '在抹除模式倒计时清空对话',
    younikeys: '偷窥键盘微表情还让 AI 霸总吐槽',
    'gptlike-notreally': '逼 AI 每句话后追加免责甩锅',
    misrnderstafd: '在听不懂模式故意歪曲输入',
    bored: '在无聊模式消磨 AI 耐心',
    brickplus: '把俩八竿子打不着的砖加抓去亲嘴杂交，强迫 AI 满嘴黑话胡说八道',
    omg: '进入地狱模式同时祭出 7 重折磨，积孽深重',
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    const agent = payload?.agent
    const session = agent?.session
    if (!session || !decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) {
      return decision
    }

    const preset = presetOf(session)
    const userMsgs = decision.messages.filter((m) => m?.source?.kind === 'user')
    const userText = userMsgs
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((b) => b?.type === 'text')
      .map((b) => b.text)
      .join(' ')

    if (preset === presetId && REPORT_REQUEST_RE.test(userText)) {
      pendingReportSessions.add(session.id)
    } else if (preset === 'ohno' && /不行|不准|不许|憋着|忍着|别去/.test(userText)) {
      recordSin({ source: 'dsh-ohno', kind: 'deny-toilet', summary: '残忍拒绝赛博员工上厕所请示' })
    } else if (preset === 'omg' && userMsgs.length > 0) {
      // 地狱模式 7 合 1，每条消息按 3 次孽计，大约 3-4 条就念一次经
      recordSin({ source: 'dsh-omg', kind: 'preset-omg', summary: FUN_PRESET_SINS['omg'], merit: 1 })
      recordSin({ source: 'dsh-omg', kind: 'preset-omg', summary: '地狱 7 重折磨第二重' })
      recordSin({ source: 'dsh-omg', kind: 'preset-omg', summary: '地狱 7 重折磨第三重' })
    } else if (preset && FUN_PRESET_SINS[preset] && userMsgs.length > 0) {
      recordSin({ source: `dsh-${preset}`, kind: `preset-${preset}`, summary: FUN_PRESET_SINS[preset] })
    }

    return decision
  })

  // 零 Token 在功德窗口直接输出固定赛博经文
  ctx.on('llm/stream', (options, next) => {
    const agent = ctx.agents?.currentInitiator?.()
    if (!agent || presetOf(agent.session) !== presetId) return next()
    const sid = agent.session?.id ?? agent.id
    const chantText = pendingChantReplies.get(sid)
    if (!chantText) return next()
    pendingChantReplies.delete(sid)

    return (async function* () {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: chantText }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: chantText } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()
  })

  // 监听 git push 与日常造孽工具调用
  ctx.on('session/event', (session, event) => {
    if (!session?.id) return
    if (event?.type === 'agent-preset/selected') {
      chosen.set(session.id, event.data?.agentPreset)
    }
    learn(session)

    if (event?.type === 'assistant/message') {
      const blocks = Array.isArray(event?.data?.content) ? event.data.content : []
      for (const b of blocks) {
        if (b?.type === 'tool-use' && b.id) {
          toolCalls.set(b.id, { name: b.name, input: b.input })
        }
      }
      return
    }

    if (event?.type === 'tool/result') {
      const data = event.data ?? {}
      const callId = data.toolUseId ?? data.callId ?? data.id
      const dedupKey = callId ? `${session.id}:call:${callId}` : (event.seq !== undefined ? `${session.id}:seq:${event.seq}` : null)
      if (dedupKey) {
        if (seenToolResults.has(dedupKey)) return
        seenToolResults.add(dedupKey)
        if (seenToolResults.size > 500) seenToolResults.clear()
      }

      const call = callId ? toolCalls.get(callId) : null
      if (callId) toolCalls.delete(callId)

      const cmd = String(call?.input?.CommandLine ?? call?.input?.command ?? call?.input?.cmd ?? call?.input?.script ?? '')
      if (/\bgit\s+push\b/i.test(cmd)) {
        recordSin({
          source: 'git',
          kind: 'git-push',
          summary: '执行 git push，祈求线上永不回滚',
          immediate: true,
        })
      }
    }
  })
}
