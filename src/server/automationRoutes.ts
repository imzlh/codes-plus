import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ENV_KEYS, readTrimmedEnv } from '../config/env.js'

export type AutomationStatus = 'active' | 'paused'
export type AutomationRecord = {
  id: string
  name: string
  prompt: string
  instructions: string
  schedule: string
  status: AutomationStatus
  targetThreadId: string | null
  cwds: string[]
  createdAtIso: string
  updatedAtIso: string
  lastRunAtIso: string | null
  lastRunCwds: string[]
  path: string
}
type TomlValue = string | number | boolean | string[]
type StoredAutomation = AutomationRecord & { extra: Record<string, TomlValue> }
type AutomationRouteContext = {
  readJsonBody: (req: IncomingMessage) => Promise<unknown>
  enqueueThreadMessage: (threadId: string, message: {
    id: string
    text: string
    imageUrls: string[]
    skills: Array<{ name: string; path: string }>
    fileAttachments: Array<{ label: string; path: string; fsPath: string }>
    collaborationMode: 'default' | 'plan'
  }) => Promise<void>
  scheduleThreadQueueDrain: (threadId: string, delayMs?: number) => void
  startProjectAutomationThread: (cwd: string) => Promise<string>
  emitNotification: (method: string, params: unknown) => void
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u
const ROOT_LIMIT = 500
const TEXT_LIMIT = 100_000
const automationMutationChains = new Map<string, Promise<unknown>>()

async function withAutomationLock<T>(id: string, work: () => Promise<T>): Promise<T> {
  const key = pathFor(id)
  const previous = automationMutationChains.get(key) ?? Promise.resolve()
  const next = previous.then(work, work)
  const settled = next.catch(() => {})
  automationMutationChains.set(key, settled)
  try { return await next }
  finally { if (automationMutationChains.get(key) === settled) automationMutationChains.delete(key) }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}
function stringValue(value: unknown, fallback = ''): string { return typeof value === 'string' ? value.trim() : fallback }
function setJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}
function home(): string { return readTrimmedEnv(ENV_KEYS.codexHome[0]) || join(homedir(), '.codex') }
function root(): string { return join(home(), 'automations') }
function pathFor(id: string): string { if (!ID_RE.test(id)) throw new Error('Invalid automation id'); return join(root(), id, 'automation.toml') }
function array(value: unknown): string[] {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  return Array.from(new Set(values.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean)))
}
function status(value: unknown): AutomationStatus {
  if (value === false) return 'paused'
  const text = stringValue(value).toLowerCase()
  return text === 'paused' || text === 'inactive' || text === 'disabled' ? 'paused' : 'active'
}
function date(value: unknown, fallback: string): string { const parsed = Date.parse(stringValue(value)); return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback }
function quote(value: string): string { return JSON.stringify(value) }
function parseString(raw: string): string {
  const text = raw.trim()
  if (text.startsWith('"') && text.endsWith('"')) { try { const value = JSON.parse(text); return typeof value === 'string' ? value : '' } catch { return text.slice(1, -1) } }
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replace(/''/gu, "'")
  return text
}
function parseArray(raw: string): string[] {
  const text = raw.trim().slice(1, -1)
  const values: string[] = []; let item = ''; let quoteChar = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!
    if ((char === '"' || char === "'") && (!quoteChar || quoteChar === char)) { quoteChar = quoteChar ? '' : char; item += char; continue }
    if (char === ',' && !quoteChar) { if (item.trim()) values.push(parseString(item)); item = ''; continue }
    item += char
  }
  if (item.trim()) values.push(parseString(item))
  return values.filter(Boolean)
}
function parseValue(raw: string): TomlValue {
  const text = raw.trim()
  if (text.startsWith('[') && text.endsWith(']')) return parseArray(text)
  if (text === 'true') return true
  if (text === 'false') return false
  if (/^-?\d+(?:\.\d+)?$/u.test(text)) return Number(text)
  return parseString(text)
}
function parseToml(raw: string): Record<string, TomlValue> {
  const result: Record<string, TomlValue> = {}
  for (const line of raw.split(/\r?\n/u)) {
    const text = line.trim(); if (!text || text.startsWith('#') || text.startsWith('[')) continue
    const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(.*)$/u.exec(text)
    if (match) result[match[1]!] = parseValue(match[2]!)
  }
  return result
}
function tomlValue(value: TomlValue): string {
  if (typeof value === 'string') return quote(value)
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  return '[' + value.map(quote).join(', ') + ']'
}
function serializeToml(value: Record<string, TomlValue>): string {
  const keys = ['name', 'prompt', 'instructions', 'schedule', 'rrule', 'status', 'enabled', 'target_thread_id', 'cwds', 'created_at', 'updated_at', 'last_run_at', ...Object.keys(value)]
  const seen = new Set<string>(); const lines: string[] = []
  for (const key of keys) { if (seen.has(key) || !(key in value)) continue; seen.add(key); lines.push(key + ' = ' + tomlValue(value[key]!)) }
  return lines.join('\n') + '\n'
}
function fromToml(id: string, path: string, values: Record<string, TomlValue>): StoredAutomation {
  const now = new Date().toISOString()
  const known = new Set(['name', 'prompt', 'instructions', 'schedule', 'rrule', 'status', 'enabled', 'target_thread_id', 'targetThreadId', 'cwds', 'cwd', 'created_at', 'updated_at', 'last_run_at', 'lastRunAt', 'last_run_cwds', 'lastRunCwds'])
  const extra: Record<string, TomlValue> = {}; for (const [key, value] of Object.entries(values)) if (!known.has(key)) extra[key] = value
  const target = stringValue(values.target_thread_id ?? values.targetThreadId) || null
  const prompt = stringValue(values.prompt ?? values.instructions)
  const instructions = stringValue(values.instructions ?? values.prompt)
  return {
    id, path, name: stringValue(values.name, 'Untitled automation'), prompt, instructions,
    schedule: stringValue(values.schedule ?? values.rrule), status: values.enabled === undefined ? status(values.status) : status(values.enabled),
    targetThreadId: target, cwds: array(values.cwds ?? values.cwd).map((cwd) => resolve(cwd)),
    createdAtIso: date(values.created_at, now), updatedAtIso: date(values.updated_at, now),
    lastRunAtIso: stringValue(values.last_run_at ?? values.lastRunAt) ? date(values.last_run_at ?? values.lastRunAt, now) : null,
    lastRunCwds: array(values.last_run_cwds ?? values.lastRunCwds).map((cwd) => resolve(cwd)),
    extra,
  }
}
function toToml(value: StoredAutomation): Record<string, TomlValue> {
  return { ...value.extra, name: value.name, prompt: value.prompt, instructions: value.instructions, schedule: value.schedule, status: value.status, target_thread_id: value.targetThreadId || '', cwds: value.cwds, created_at: value.createdAtIso, updated_at: value.updatedAtIso, last_run_at: value.lastRunAtIso || '', last_run_cwds: value.lastRunCwds }
}
function publicRecord(value: StoredAutomation): AutomationRecord { const { extra: _extra, ...result } = value; return result }
async function readOne(id: string): Promise<StoredAutomation | null> {
  const path = pathFor(id)
  try { return fromToml(id, path, parseToml(await readFile(path, 'utf8'))) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
}
async function writeOne(value: StoredAutomation): Promise<void> { await mkdir(join(root(), value.id), { recursive: true }); await writeFile(value.path, serializeToml(toToml(value)), 'utf8') }
async function listAll(): Promise<StoredAutomation[]> {
  let ids: string[] = []; try { ids = await readdir(root()) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
  const values: StoredAutomation[] = []
  for (const id of ids.slice(0, ROOT_LIMIT)) { if (!ID_RE.test(id)) continue; const value = await readOne(id); if (value) values.push(value) }
  return values.sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso) || a.id.localeCompare(b.id))
}
function bodyRecord(value: unknown): Record<string, unknown> { const outer = record(value) || {}; return record(outer.automation) || outer }
function idFrom(url: URL, body: Record<string, unknown>): string { return stringValue(body.automationId ?? body.id ?? url.searchParams.get('automationId') ?? url.searchParams.get('id')) }
function threadFrom(url: URL, body: Record<string, unknown>): string { return stringValue(body.threadId ?? body.targetThreadId ?? body.target_thread_id ?? url.searchParams.get('threadId')) }
function cwdFrom(url: URL, body: Record<string, unknown>): string { return stringValue(body.cwd ?? url.searchParams.get('cwd')) }
function text(name: string, value: unknown, required = false): string { const result = stringValue(value); if (required && !result) throw new Error(name + ' is required'); if (result.length > TEXT_LIMIT) throw new Error(name + ' is too long'); return result }
function validateId(value: string): string { if (!ID_RE.test(value)) throw new Error('Invalid automation id'); return value }
function nextRecord(body: Record<string, unknown>, old: StoredAutomation | null, id: string, path: string): StoredAutomation {
  const now = new Date().toISOString(); const base: StoredAutomation = old || { id, path, name: 'New automation', prompt: '', instructions: '', schedule: '', status: 'active', targetThreadId: null, cwds: [], createdAtIso: now, updatedAtIso: now, lastRunAtIso: null, lastRunCwds: [], extra: {} }
  const cwdValue = body.cwds ?? body.workingDirectories ?? body.cwd
  const cwds = cwdValue === undefined ? base.cwds : array(Array.isArray(cwdValue) ? cwdValue : [cwdValue]).map((cwd) => resolve(cwd))
  const prompt = body.prompt === undefined ? base.prompt : text('prompt', body.prompt)
  const instructions = body.instructions === undefined ? (prompt || base.instructions) : text('instructions', body.instructions)
  const next: StoredAutomation = {
    ...base,
    name: body.name === undefined && body.title === undefined ? base.name : text('name', body.name ?? body.title, true),
    prompt,
    instructions,
    schedule: body.schedule === undefined && body.rrule === undefined ? base.schedule : text('schedule', body.schedule ?? body.rrule),
    status: body.enabled === undefined && body.status === undefined ? base.status : status(body.enabled ?? body.status),
    targetThreadId: body.targetThreadId === undefined && body.target_thread_id === undefined && body.threadId === undefined ? base.targetThreadId : stringValue(body.targetThreadId ?? body.target_thread_id ?? body.threadId) || null,
    cwds,
    updatedAtIso: now,
  }
  const scheduleChanged = next.schedule !== base.schedule
  const cwdsChanged = next.cwds.length !== base.cwds.length || next.cwds.some((cwd, index) => cwd !== base.cwds[index])
  if (scheduleChanged || cwdsChanged) {
    next.lastRunAtIso = null
    next.lastRunCwds = []
  }
  return next
}
function heartbeat(value: StoredAutomation): string {
  const escape = (textValue: string) => textValue.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
  return '<codex_automation>\n<automation_id>' + escape(value.id) + '</automation_id>\n<current_time_iso>' + new Date().toISOString() + '</current_time_iso>\n<instructions>' + escape(value.instructions || value.prompt) + '</instructions>\n</codex_automation>'
}
function isThread(value: StoredAutomation): boolean { return Boolean(value.targetThreadId) && value.cwds.length === 0 }
function isProject(value: StoredAutomation): boolean { return !value.targetThreadId && value.cwds.length > 0 }
function readRawCwds(body: Record<string, unknown>): string[] {
  const value = body.cwds ?? body.workingDirectories ?? body.cwd
  return array(value)
}

function cronFieldMatches(value: number, field: string, minimum: number, maximum: number): boolean {
  const text = field.trim()
  if (!text) return false
  return text.split(',').some((part) => {
    const item = part.trim()
    if (!item) return false
    const [base, stepText] = item.split('/', 2)
    const step = stepText === undefined ? 1 : Number(stepText)
    if (!Number.isInteger(step) || step < 1) return false
    let start = minimum
    let end = maximum
    if (base && base !== '*') {
      const range = base.split('-', 2)
      const parsedStart = Number(range[0])
      if (!Number.isInteger(parsedStart)) return false
      start = parsedStart
      end = range[1] === undefined ? parsedStart : Number(range[1])
      if (!Number.isInteger(end)) return false
    }
    if (start < minimum || end > maximum || start > end) return false
    return value >= start && value <= end && (value - start) % step === 0
  })
}

function parseEveryMs(schedule: string): number | null {
  const match = /^@every\s+(\d+)\s*(ms|s|m|h|d)?$/iu.exec(schedule.trim())
  if (!match) return null
  const amount = Number(match[1])
  const unit = (match[2] ?? 'ms').toLowerCase()
  const multiplier = unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000
  const result = amount * multiplier
  return Number.isFinite(result) && result > 0 ? result : null
}

type RRuleSpec = {
  frequency: 'minutely' | 'hourly' | 'daily' | 'weekly' | 'monthly'
  interval: number
  byMinute: number[]
  byHour: number[]
  byDay: number[]
  byMonthDay: number[]
}

function parseRRule(schedule: string): RRuleSpec | null {
  if (!/^freq=/iu.test(schedule.trim())) return null
  const fields: Record<string, string> = {}
  for (const part of schedule.trim().split(';')) {
    const [key, ...rest] = part.split('=')
    if (!key || rest.length === 0) return null
    fields[key.trim().toUpperCase()] = rest.join('=').trim().toUpperCase()
  }
  const frequencyText = fields.FREQ?.toLowerCase()
  if (!frequencyText || !['minutely', 'hourly', 'daily', 'weekly', 'monthly'].includes(frequencyText)) return null
  const interval = fields.INTERVAL === undefined ? 1 : Number(fields.INTERVAL)
  if (!Number.isInteger(interval) || interval < 1) return null
  const parseNumbers = (value: string | undefined, min: number, max: number): number[] => {
    if (!value) return []
    const values = value.split(',').map(Number)
    return values.every((item) => Number.isInteger(item) && item >= min && item <= max) ? values : []
  }
  const byMinute = parseNumbers(fields.BYMINUTE, 0, 59)
  const byHour = parseNumbers(fields.BYHOUR, 0, 23)
  const byMonthDay = parseNumbers(fields.BYMONTHDAY, 1, 31)
  const dayNames: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 }
  const byDay = fields.BYDAY ? fields.BYDAY.split(',').map((value) => dayNames[value]).filter((value): value is number => value !== undefined) : []
  if ((fields.BYMINUTE && byMinute.length === 0) || (fields.BYHOUR && byHour.length === 0) || (fields.BYMONTHDAY && byMonthDay.length === 0) || (fields.BYDAY && byDay.length === 0)) return null
  return { frequency: frequencyText as RRuleSpec['frequency'], interval, byMinute, byHour, byDay, byMonthDay }
}

function rruleMatches(rule: RRuleSpec, now: Date, lastRunAtMs: number | null): boolean {
  if (rule.byMinute.length > 0 && !rule.byMinute.includes(now.getMinutes())) return false
  if (rule.byHour.length > 0 && !rule.byHour.includes(now.getHours())) return false
  if (rule.byDay.length > 0 && !rule.byDay.includes(now.getDay())) return false
  if (rule.byMonthDay.length > 0 && !rule.byMonthDay.includes(now.getDate())) return false
  if (lastRunAtMs === null) return true
  const elapsed = now.getTime() - lastRunAtMs
  const intervalMs = rule.frequency === 'minutely' ? 60_000 : rule.frequency === 'hourly' ? 3_600_000 : rule.frequency === 'daily' ? 86_400_000 : rule.frequency === 'weekly' ? 7 * 86_400_000 : 30 * 86_400_000
  return elapsed >= rule.interval * intervalMs
}

function validCronField(field: string, minimum: number, maximum: number): boolean {
  const parts = field.split(',')
  if (parts.length === 0 || parts.some((part) => !part.trim())) return false
  return parts.every((part) => {
    const [base, stepText, extra] = part.trim().split('/')
    if (extra !== undefined) return false
    if (stepText !== undefined && (!/^\d+$/u.test(stepText) || Number(stepText) < 1)) return false
    if (base === '*') return true
    const range = base?.split('-') ?? []
    if (range.length < 1 || range.length > 2 || range.some((value) => !/^\d+$/u.test(value))) return false
    const start = Number(range[0])
    const end = range.length === 1 ? start : Number(range[1])
    return start >= minimum && start <= maximum && end >= minimum && end <= maximum && start <= end
  })
}

export function validateAutomationSchedule(schedule: string): string | null {
  const text = schedule.trim().toLowerCase()
  if (!text || text === 'manual' || text === 'off' || text === 'disabled') return null
  if (text.startsWith('@every')) return parseEveryMs(text) === null ? 'Use @every followed by a positive duration such as 15m, 1h, or 30s.' : null
  if (/^freq=/iu.test(text)) return parseRRule(text) === null ? 'Use a valid RRULE such as FREQ=DAILY;BYHOUR=9;BYMINUTE=0.' : null
  const aliases = new Set(['@hourly', '@daily', '@midnight', '@weekly', '@monthly'])
  if (aliases.has(text)) return null
  const fields = text.split(/\s+/u)
  if (fields.length !== 5) return 'Use a five-field numeric cron expression, @hourly, @daily, @weekly, @monthly, or @every <duration>.'
  const ranges: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]]
  if (fields.some((field, index) => !validCronField(field, ...ranges[index]!))) return 'The cron expression contains a field outside its allowed numeric range.'
  return null
}

export function matchesAutomationSchedule(schedule: string, now: Date, lastRunAtMs: number | null = null): boolean {
  const text = schedule.trim().toLowerCase()
  if (!text || text === 'manual' || text === 'off' || text === 'disabled') return false
  const everyMs = parseEveryMs(text)
  if (everyMs !== null) return lastRunAtMs === null || now.getTime() - lastRunAtMs >= everyMs
  const rrule = parseRRule(text)
  if (rrule) return rruleMatches(rrule, now, lastRunAtMs)
  const aliases: Record<string, string> = {
    '@hourly': '0 * * * *',
    '@daily': '0 0 * * *',
    '@midnight': '0 0 * * *',
    '@weekly': '0 0 * * 0',
    '@monthly': '0 0 1 * *',
  }
  const fields = (aliases[text] ?? text).split(/\s+/u)
  if (fields.length !== 5 || validateAutomationSchedule(schedule) !== null) return false
  if (lastRunAtMs !== null && Math.floor(lastRunAtMs / 60_000) >= Math.floor(now.getTime() / 60_000)) return false
  const minute = now.getMinutes()
  const hour = now.getHours()
  const day = now.getDate()
  const month = now.getMonth() + 1
  const weekDay = now.getDay()
  const dayOfMonthMatches = cronFieldMatches(day, fields[2]!, 1, 31)
  const dayOfWeekMatches = cronFieldMatches(weekDay, fields[4]!, 0, 7)
    || (weekDay === 0 && cronFieldMatches(7, fields[4]!, 0, 7))
  const dayOfMonthWildcard = fields[2] === '*'
  const dayOfWeekWildcard = fields[4] === '*'
  const calendarDayMatches = dayOfMonthWildcard && dayOfWeekWildcard
    ? true
    : dayOfMonthWildcard
      ? dayOfWeekMatches
      : dayOfWeekWildcard
        ? dayOfMonthMatches
        : dayOfMonthMatches || dayOfWeekMatches
  return cronFieldMatches(minute, fields[0]!, 0, 59)
    && cronFieldMatches(hour, fields[1]!, 0, 23)
    && calendarDayMatches
    && cronFieldMatches(month, fields[3]!, 1, 12)
    && cronFieldMatches(weekDay, fields[4]!, 0, 6)
}

async function queueAutomation(value: StoredAutomation, threadId: string, context: AutomationRouteContext): Promise<void> {
  await context.enqueueThreadMessage(threadId, {
    id: randomUUID(),
    text: heartbeat(value),
    imageUrls: [],
    skills: [],
    fileAttachments: [],
    collaborationMode: 'default',
  })
  context.scheduleThreadQueueDrain(threadId, 0)
  context.emitNotification('codes/automation/queued', {
    threadId,
    automationId: value.id,
    queuedAtIso: new Date().toISOString(),
  })
}

async function runProjectAutomationForCwd(value: StoredAutomation, cwd: string, context: AutomationRouteContext): Promise<string> {
  const threadId = (await context.startProjectAutomationThread(cwd)).trim()
  if (!threadId) throw new Error('Project automation thread/start did not return a thread id')
  await queueAutomation(value, threadId, context)
  return threadId
}

async function markRun(value: StoredAutomation, at: Date): Promise<void> {
  value.lastRunAtIso = at.toISOString()
  value.lastRunCwds = []
  value.updatedAtIso = at.toISOString()
  await writeOne(value)
}

async function markCwdRun(value: StoredAutomation, cwd: string): Promise<void> {
  if (!value.lastRunCwds.includes(cwd)) value.lastRunCwds = [...value.lastRunCwds, cwd]
  value.updatedAtIso = new Date().toISOString()
  await writeOne(value)
}

export class AutomationScheduler {
  private readonly timer: ReturnType<typeof setInterval> | null
  private readonly lastRunAtByKey = new Map<string, number>()
  private running = false
  private disposed = false

  constructor(
    private readonly context: AutomationRouteContext,
    private readonly intervalMs = 15_000,
    autoStart = true,
  ) {
    this.timer = autoStart ? setInterval(() => { void this.tick() }, intervalMs) : null
    this.timer?.unref?.()
    if (autoStart) void this.tick()
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearInterval(this.timer)
    this.lastRunAtByKey.clear()
  }

  async tick(now = new Date()): Promise<void> {
    if (this.running || this.disposed) return
    this.running = true
    try {
      for (const listed of await listAll()) {
        if (this.disposed) break
        try {
          await withAutomationLock(listed.id, async () => {
            const value = await readOne(listed.id)
            if (!value || value.status !== 'active' || !value.schedule.trim()) return
            const persistedPrevious = value.lastRunAtIso ? Date.parse(value.lastRunAtIso) : NaN
            const previous = Number.isFinite(persistedPrevious) ? persistedPrevious : (this.lastRunAtByKey.get(value.id) ?? null)
            if (!matchesAutomationSchedule(value.schedule, now, previous)) return
            if (isProject(value)) {
              for (const cwd of value.cwds) {
                if (value.lastRunCwds.includes(cwd)) continue
                await runProjectAutomationForCwd(value, cwd, this.context)
                // Commit each successful cwd before attempting the next one. If a
                // later cwd fails, the next tick resumes from the first unfinished cwd.
                await markCwdRun(value, cwd)
              }
            } else if (isThread(value) && value.targetThreadId) {
              await queueAutomation(value, value.targetThreadId, this.context)
            }
            // Persist only after every target accepted the queued heartbeat. A failed
            // project thread/start must remain eligible for retry on the next tick.
            await markRun(value, now)
            this.lastRunAtByKey.set(value.id, now.getTime())
          })
        } catch (error) {
          this.context.emitNotification('codes/automation/failed', {
            automationId: listed.id,
            error: error instanceof Error ? error.message : 'Automation run failed',
            atIso: now.toISOString(),
          })
        }
      }
    } catch {
      // Scheduling is best effort; the next tick retries active automations.
    } finally {
      this.running = false
    }
  }
}

export async function removeAutomationsForThreadIds(threadIds: Iterable<string>): Promise<void> {
  const wanted = new Set(Array.from(threadIds).map((value) => value.trim()).filter(Boolean))
  for (const value of await listAll()) if (value.targetThreadId && wanted.has(value.targetThreadId)) await rm(join(root(), value.id), { recursive: true, force: true })
}

export async function handleAutomationRoutes(req: IncomingMessage, res: ServerResponse, url: URL, context: AutomationRouteContext): Promise<boolean> {
  const threadCollection = req.method === 'GET' && url.pathname === '/codex-api/thread-automations'
  const projectCollection = req.method === 'GET' && url.pathname === '/codex-api/project-automations'
  if (threadCollection || projectCollection) {
    try {
      const grouped: Record<string, AutomationRecord[]> = {}
      for (const value of await listAll()) {
        if (threadCollection && (!isThread(value) || !value.targetThreadId)) continue
        if (projectCollection && !isProject(value)) continue
        const keys = threadCollection ? [value.targetThreadId!] : value.cwds
        for (const key of keys) (grouped[key] ||= []).push(publicRecord(value))
      }
      setJson(res, 200, { data: grouped, automations: grouped })
    } catch (error) { setJson(res, 500, { error: error instanceof Error ? error.message : 'Failed to list automations' }) }
    return true
  }
  const threadRoute = url.pathname === '/codex-api/thread-automation'
  const projectRoute = url.pathname === '/codex-api/project-automation'
  const runRoute = req.method === 'POST' && url.pathname === '/codex-api/thread-automation/run'
  const projectRunRoute = req.method === 'POST' && url.pathname === '/codex-api/project-automation/run'
  if (!threadRoute && !projectRoute && !runRoute && !projectRunRoute) return false
  let body: Record<string, unknown>
  try { body = bodyRecord(await context.readJsonBody(req)) } catch { setJson(res, 400, { error: 'Invalid JSON body' }); return true }
  try {
    const requestedId = idFrom(url, body)
    const automationId = requestedId ? validateId(requestedId) : (req.method === 'POST' && !runRoute && !projectRunRoute ? randomUUID() : (() => { throw new Error('automationId is required') })())
    await withAutomationLock(automationId, async () => {
    const old = await readOne(automationId)
    if (runRoute) {
      const threadId = threadFrom(url, body); if (!threadId || !old || old.targetThreadId !== threadId) throw new Error('Thread automation not found')
      if (old.status === 'paused') throw new Error('Automation is paused')
      await queueAutomation(old, threadId, context)
      await markRun(old, new Date())
      setJson(res, 200, { ok: true, queued: true, threadId, automationId }); return true
    }
    if (projectRunRoute) {
      const rawCwd = cwdFrom(url, body)
      if (!rawCwd || !isAbsolute(rawCwd)) throw new Error('Project automation requires an absolute cwd')
      const cwd = resolve(rawCwd)
      if (!old || !isProject(old) || !old.cwds.includes(cwd)) throw new Error('Project automation not found')
      if (old.status === 'paused') throw new Error('Automation is paused')
      const threadId = await runProjectAutomationForCwd(old, cwd, context)
      await markRun(old, new Date())
      setJson(res, 200, { ok: true, queued: true, queuedThreadIds: [threadId], automationId }); return true
    }
    if (req.method === 'GET') {
      if (!old || (threadRoute && old.targetThreadId !== threadFrom(url, body))) { setJson(res, 404, { error: 'Automation not found' }); return true }
      if (projectRoute) { const cwd = cwdFrom(url, body); if (!cwd || !old.cwds.includes(resolve(cwd))) { setJson(res, 404, { error: 'Automation not found' }); return true } }
      setJson(res, 200, { data: publicRecord(old), automation: publicRecord(old) }); return true
    }
    if (req.method === 'DELETE') {
      if (!old) { setJson(res, 404, { error: 'Automation not found' }); return true }
      if (threadRoute && (!threadFrom(url, body) || old.targetThreadId !== threadFrom(url, body))) throw new Error('Thread automation not found')
      if (projectRoute) { const rawCwd = cwdFrom(url, body); if (!rawCwd) throw new Error('cwd is required'); const cwd = resolve(rawCwd); if (!isAbsolute(cwd) || !old.cwds.includes(cwd)) throw new Error('Project automation not found'); if (old.cwds.length > 1) { old.cwds = old.cwds.filter((item) => item !== cwd); old.updatedAtIso = new Date().toISOString(); await writeOne(old) } else await rm(join(root(), old.id), { recursive: true, force: true }) }
      else await rm(join(root(), old.id), { recursive: true, force: true })
      setJson(res, 200, { ok: true, removed: true, automationId }); return true
    }
    if (req.method !== 'PUT' && req.method !== 'POST') { setJson(res, 405, { error: 'Method not allowed' }); return true }
    if (projectRoute) {
      const rawCwds = readRawCwds(body)
      if (rawCwds.length === 0 || rawCwds.some((cwd) => !isAbsolute(cwd))) {
        throw new Error('Project automation requires absolute cwd values')
      }
    }
    const next = nextRecord(body, old, automationId, pathFor(automationId))
    const scheduleError = validateAutomationSchedule(next.schedule)
    if (scheduleError) throw new Error(scheduleError)
    if (threadRoute) { const threadId = threadFrom(url, body); if (!threadId) throw new Error('threadId is required'); next.targetThreadId = threadId; next.cwds = [] }
    if (projectRoute) { if (!next.cwds.length || next.cwds.some((cwd) => !isAbsolute(cwd))) throw new Error('Project automation requires an absolute cwd'); next.targetThreadId = null }
    await writeOne(next); setJson(res, 200, { data: publicRecord(next), automation: publicRecord(next) })
    })
  } catch (error) { setJson(res, 400, { error: error instanceof Error ? error.message : 'Automation request failed' }) }
  return true
}
