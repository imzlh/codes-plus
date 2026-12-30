#!/usr/bin/env bun
// Synthetic JSON-RPC process for test-web-restart-browser.mjs. It never calls a
// provider and refuses to start without the runner's temporary-home marker.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

if (process.argv.includes('--version')) {
  console.log('codex-cli 0.179.0-synthetic-web-restart')
  process.exit(0)
}
const home = process.env.CODEX_HOME
const cwd = process.env.CODES_RESTART_FIXTURE_WORKSPACE
if (!home || !cwd || !existsSync(join(home, '.codes-web-restart-fixture'))) {
  throw new Error('Synthetic app-server requires an isolated runner home')
}
if (process.argv[2] !== 'app-server') throw new Error('Only synthetic app-server and --version are supported')
const threadId = 'thread-web-restart-fixture'
const turnId = 'turn-web-restart-fixture'
const agentId = 'agent-web-restart-fixture'
const approvalId = 7301
const log = join(home, 'calls.jsonl')
const sessionPath = join(home, 'sessions', 'synthetic-rollout.jsonl')
const text = { partial: 'Restart fixture partial output.', offline: '\nOffline output survived the Web outage.', final: '\nFinal output after approval.' }
let started = false
let offlineSent = false
let approvalSent = false
let completed = false
let approved = false
let command
let publicText = ''
let revision = 0
let inputText = ''
mkdirSync(join(home, 'sessions'), { recursive: true })
writeFileSync(sessionPath, '')
function record(value) { appendFileSync(log, JSON.stringify(value) + '\n') }
function send(value) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n') }
function notice(method, params) { send({ method, params }) }
function userItem() { return { id: 'user-web-restart-fixture', type: 'userMessage', content: [{ type: 'text', text: inputText }] } }
function agentItem() { return { id: agentId, type: 'agentMessage', text: publicText, phase: completed ? 'final_answer' : 'commentary' } }
function items() { return started ? [userItem(), agentItem(), ...(command ? [command] : [])] : [] }
function turn(itemsView = 'full') { return { id: turnId, status: completed ? 'completed' : 'inProgress', itemsView, items: itemsView === 'notLoaded' ? [] : items() } }
function thread(includeTurns = false) {
  return { id: threadId, name: completed ? 'Restart fixture completed' : 'Restart fixture', cwd, path: sessionPath, preview: 'Synthetic Web restart acceptance',
    createdAt: 1798588800, updatedAt: 1798588800, modelProvider: 'synthetic', historyMode: 'paginated', source: 'cli',
    status: { type: started && !completed ? 'active' : 'idle', activeFlags: [] },
    ...(started && !completed ? { activeTurnId: turnId } : {}), ...(includeTurns ? { turns: started ? [turn()] : [] } : {}) }
}
function delta(value) { publicText += value; revision++; notice('item/agentMessage/delta', { threadId, turnId, itemId: agentId, delta: value }) }
function finish() {
  if (completed || !approved) return
  command = { ...command, status: 'completed', aggregatedOutput: 'synthetic approval accepted\n', exitCode: 0, durationMs: 1 }
  notice('item/completed', { threadId, turnId, item: command })
  delta(text.final)
  completed = true; revision++
  notice('item/completed', { threadId, turnId, item: agentItem() })
  notice('turn/completed', { threadId, turn: turn() })
  notice('thread/status/changed', { threadId, status: { type: 'idle', activeFlags: [] } })
  notice('thread/name/updated', { threadId, threadName: 'Restart fixture completed' })
  record({ checkpoint: 'completed', threadId, turnId })
}
process.on('SIGUSR2', () => {
  if (!started || completed || offlineSent) return
  offlineSent = true
  delta(text.offline)
  record({ checkpoint: 'offline-emitted', threadId, turnId })
})
process.on('SIGUSR1', () => {
  if (!offlineSent || completed || approvalSent) return
  approvalSent = true
  command = { id: 'command-web-restart-fixture', type: 'commandExecution', command: 'bun synthetic-check', cwd, status: 'inProgress', aggregatedOutput: '', exitCode: null, commandActions: [] }
  notice('item/started', { threadId, turnId, item: command })
  send({ id: approvalId, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId: command.id, command: command.command, cwd,
    reason: 'Synthetic request retained across a Web process restart.', availableDecisions: ['accept', 'decline'] } })
  record({ checkpoint: 'approval-emitted', threadId, turnId })
})
record({ fixture: true, codexPid: process.pid, keeperPid: process.ppid, cwd: process.cwd(), threadId, turnId })
for await (const line of createInterface({ input: process.stdin })) {
  let request
  try { request = JSON.parse(line) } catch { continue }
  record(request)
  const { id, method, params = {}, result } = request
  if (!method) {
    if (id === approvalId && result?.decision === 'accept' && !approved) { approved = true; record({ checkpoint: 'approval-accepted', id }); finish() }
    continue
  }
  let response
  if (method === 'initialize') response = { userAgent: 'synthetic-codex-web-restart' }
  else if (method === 'initialized') continue
  else if (method === 'thread/list') response = { data: params.archived ? [] : [thread()], nextCursor: null }
  else if (method === 'thread/read' || method === 'thread/resume') response = { thread: thread(params.includeTurns === true), model: 'synthetic-model', modelProvider: 'synthetic', cwd, approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }, reasoningEffort: 'medium' }
  else if (method === 'thread/turns/list') response = { threadId, data: started ? [turn(params.itemsView ?? 'notLoaded')] : [], nextCursor: null, itemsRevision: String(revision) }
  else if (method === 'thread/items/list' || method === 'thread/items/read') {
    const current = items(); const afterId = typeof params.cursor === 'object' ? params.cursor?.itemId : ''
    const after = afterId ? current.findIndex(item => item.id === afterId) : -1
    response = { threadId, data: current.slice(after + 1).filter(item => method !== 'thread/items/read' || params.itemIds?.includes(item.id)).map(item => ({ threadId, turnId, item })), nextCursor: null }
  } else if (method === 'turn/start') {
    if (started) { send({ id, error: { code: -32602, message: 'Synthetic turn/start duplicated' } }); continue }
    started = true; inputText = (params.input ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n'); revision++
    const acceptedTurn = { id: turnId, status: 'inProgress', items: [], error: null }
    send({ id, result: { turn: acceptedTurn } })
    notice('turn/started', { threadId, turn: acceptedTurn })
    notice('item/started', { threadId, turnId, item: userItem() })
    notice('item/completed', { threadId, turnId, item: userItem() })
    notice('item/started', { threadId, turnId, item: agentItem() })
    delta(text.partial)
    record({ checkpoint: 'partial-emitted', threadId, turnId }); continue
  } else if (method === 'config/read') response = { config: { model: 'synthetic-model', model_reasoning_effort: 'medium', model_provider: '', sandbox_mode: 'workspace-write', approval_policy: 'on-request', web_search: 'disabled', features: {} }, origins: {}, layers: [] }
  else if (method === 'configRequirements/read') response = { requirements: null }
  else if (method === 'model/list') response = { data: [{ id: 'synthetic-model', model: 'synthetic-model', displayName: 'Synthetic model', isDefault: true, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Synthetic fixture' }], defaultReasoningEffort: 'medium' }], nextCursor: null }
  else if (method === 'collaborationMode/list') response = { data: [{ name: 'Default', mode: 'default' }, { name: 'Plan', mode: 'plan' }] }
  else if (method === 'account/read') response = { account: null, requiresOpenaiAuth: false }
  else if (method === 'account/rateLimits/read') response = { rateLimits: null, rateLimitsByLimitId: null }
  else if (method === 'thread/goal/get') response = { goal: null }
  else if (method === 'thread/queue/list') response = { entries: [] }
  else if (method === 'thread/loaded/list') response = { data: [threadId], nextCursor: null }
  else if (method === 'skills/list') response = { data: [{ cwd, skills: [], errors: [] }] }
  else if (['project/list', 'threadSection/list', 'permissionProfile/list', 'experimentalFeature/list', 'mcpServerStatus/list', 'plugin/list', 'app/list', 'plugin/installed', 'app/installed'].includes(method)) response = { data: [], nextCursor: null }
  else if (['thread/settings/update', 'thread/name/set', 'thread/readState/update', 'thread/unsubscribe', 'turn/settings/update', 'config/batchWrite'].includes(method)) response = {}
  else { send({ id, error: { code: -32601, message: 'Synthetic fixture method not supported: ' + method } }); continue }
  send({ id, result: response })
}
