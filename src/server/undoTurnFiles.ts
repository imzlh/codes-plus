import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { devNull } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

type RecordValue = Record<string, unknown>
type UndoSource = {
  rpc(method: string, params: unknown): Promise<unknown>
  getStreamEvents(threadId: string, limit: number): Array<{ method: string; params: unknown }>
}
type Change = {
  path: string
  kind: 'add' | 'delete' | 'update'
  mode?: string
  originalId?: string
  resultId?: string
  hunks: string
  content?: string
}
type ReapplyPatch = {
  cwd: string
  patch: string
  paths: string[]
}

const missingPatch = '此回合缺少可核验的完整补丁，无法安全撤销。'
const invalidPath = '文件路径不安全或不在当前工作目录内，无法撤销。'
const conflict = '文件已被修改或已撤销，无法安全撤销此回合。'
const maxBytes = 16 * 1024 * 1024

function record(value: unknown): RecordValue {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {}
}

function checkedPath(cwd: string, value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value
    || /[\0-\x1f"]/u.test(value) || value.split(/[\\/]/u).includes('..')) throw new Error(invalidPath)
  const path = relative(cwd, resolve(cwd, value)).split(sep).join('/')
  if (!path || isAbsolute(path) || /[\\:]/u.test(path) || path.split('/').some(part => part === '..' || /^\.git[. ]*$/iu.test(part))) {
    throw new Error(invalidPath)
  }
  return path
}

function headerPath(cwd: string, raw: string, side: 'a' | 'b'): string | null {
  if (raw === '/dev/null') return null
  let name = raw.replace(/\t$/u, '')
  if (name.startsWith('"') && name.endsWith('"')) {
    name = name.slice(1, -1).replace(/(?:\\[0-7]{3})+/gu, rawBytes => {
      const bytes = rawBytes.split('\\').slice(1).map(byte => parseInt(byte, 8))
      return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes))
    })
  }
  if (!name.startsWith(side + '/') || isAbsolute(name.slice(2))) throw new Error(invalidPath)
  return checkedPath(cwd, name.slice(2))
}

function parseDiff(cwd: string, diff: string): Change[] {
  if (!diff || Buffer.byteLength(diff) > maxBytes || diff.includes('\0')) throw new Error(missingPatch)
  return diff.split(/(?=^diff --git )/mu).map(block => {
    const start = block.indexOf('\n@@ ')
    if (start < 0) throw new Error(missingPatch)
    const header = block.slice(0, start).split('\n')
    const newName = header.pop()
    const oldName = header.pop()
    if (!oldName?.startsWith('--- ') || !newName?.startsWith('+++ ')) throw new Error(missingPatch)
    const oldPath = headerPath(cwd, oldName.slice(4), 'a')
    const newPath = headerPath(cwd, newName.slice(4), 'b')
    const path = oldPath ?? newPath
    if (!path || (oldPath && newPath && oldPath !== newPath)) throw new Error(missingPatch)
    const kind = oldPath === null ? 'add' : newPath === null ? 'delete' : 'update'
    if (header[0]?.startsWith('diff --git ')) {
      const oldLabel = oldName.slice(4).replace(/\t$/u, '')
      const newLabel = newName.slice(4).replace(/\t$/u, '')
      const from = oldPath ? oldLabel : newLabel.replace(/^("?)b\//u, '$1a/')
      const to = newPath ? newLabel : oldLabel.replace(/^("?)a\//u, '$1b/')
      if (header.shift() !== 'diff --git ' + from + ' ' + to) throw new Error(invalidPath)
    }
    let mode: string | undefined
    if (kind !== 'update') {
      const entry = /^(new|deleted) file mode (100644|100755)$/u.exec(header.shift() ?? '')
      if (!entry || (entry[1] === 'new') !== (kind === 'add')) throw new Error(missingPatch)
      mode = entry[2]
    }
    const index = /^index ([0-9a-f]{7,64})\.\.([0-9a-f]{7,64})(?: (100644|100755))?$/u.exec(header[0] ?? '')
    if (header.length !== (index ? 1 : 0)) throw new Error(missingPatch)
    return { path, kind, mode: mode ?? index?.[3], originalId: index?.[1], resultId: index?.[2], hunks: block.slice(start + 1) }
  })
}

function matchesBlob(text: string, id: string): boolean {
  const algorithm = id.length > 40 ? 'sha256' : 'sha1'
  return createHash(algorithm).update('blob ' + Buffer.byteLength(text) + '\0').update(text).digest('hex').startsWith(id)
}

function linesOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/gu) ?? []
}

function reverseHunks(change: Change, current: string): string {
  const { hunks, resultId, originalId, kind } = change
  if (kind !== 'delete' && resultId && !matchesBlob(current, resultId)) throw new Error(conflict)
  const lines = linesOf(current)
  let restored = ''
  let cursor = 0
  let delta = 0
  for (const block of hunks.split(/(?=^@@ )/mu)) {
    const body = linesOf(block)
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(body.shift() ?? '')
    if (!header) throw new Error(missingPatch)
    const oldCount = Number(header[2] ?? 1)
    const newCount = Number(header[4] ?? 1)
    const offset = Number(header[3]) - (newCount ? 1 : 0)
    if (offset < cursor || offset > lines.length || offset + delta !== Number(header[1]) - (oldCount ? 1 : 0)) {
      throw new Error(conflict)
    }
    if (offset !== cursor && !resultId) throw new Error(missingPatch)
    restored += lines.slice(cursor, offset).join('')
    let before = 0
    let after = 0
    for (let index = 0; index < body.length; index++) {
      const line = body[index]
      if (!['+', '-', ' '].includes(line[0])) throw new Error(missingPatch)
      let content = line.slice(1)
      if (!content.endsWith('\n')) throw new Error(missingPatch)
      if (body[index + 1]?.trimEnd() === '\\ No newline at end of file') {
        content = content.slice(0, -1)
        index++
      }
      if (line[0] !== '-' && lines[offset + after++] !== content) throw new Error(conflict)
      if (line[0] !== '+') {
        restored += content
        before++
      }
    }
    if (oldCount !== before || newCount !== after) throw new Error(missingPatch)
    cursor = offset + after
    delta += before - after
  }
  if (cursor !== lines.length && !resultId) throw new Error(missingPatch)
  restored += lines.slice(cursor).join('')
  if (kind === 'add' ? restored !== '' : originalId && !matchesBlob(restored, originalId)) throw new Error(missingPatch)
  if (kind === 'update' && restored === current) throw new Error(missingPatch)
  return restored
}

function itemChanges(turn: RecordValue): RecordValue[] {
  if (!Array.isArray(turn.items) || (turn.itemsView && turn.itemsView !== 'full')) throw new Error(missingPatch)
  return turn.items.flatMap(item => {
    const entry = record(item)
    if (entry.type !== 'fileChange' || entry.status === 'declined') return []
    if (entry.status !== 'completed' || !Array.isArray(entry.changes) || !entry.changes.length) throw new Error(missingPatch)
    return entry.changes.map(record)
  })
}

function changeFromItem(cwd: string, item: RecordValue): Change {
  const path = checkedPath(cwd, item.path)
  const { type, move_path, movePath } = record(item.kind)
  const diff = item.diff
  if (move_path || movePath || typeof diff !== 'string' || !diff || /[\0\uFFFD]/u.test(diff)) throw new Error(missingPatch)
  if ((type === 'add' || type === 'delete') && !diff.startsWith('diff --git ')) {
    return { path, kind: type, content: diff, mode: '100644', hunks: '' }
  }
  if (type === 'update' && diff.startsWith('@@ ')) return { path, kind: type, hunks: diff }
  const changes = parseDiff(cwd, diff)
  if (changes.length !== 1 || changes[0].path !== path || changes[0].kind !== type) throw new Error(missingPatch)
  return changes[0]
}

function selectChanges(source: UndoSource, threadId: string, cwd: string, turns: RecordValue[]): Change[] {
  const snapshots = new Map<string, string>()
  for (const event of source.getStreamEvents(threadId, Number.MAX_SAFE_INTEGER)) {
    if (event.method !== 'turn/diff/updated') continue
    const params = record(event.params)
    if (params.threadId === threadId && typeof params.turnId === 'string' && typeof params.diff === 'string') {
      snapshots.set(params.turnId, params.diff)
    }
  }
  const [target, ...later] = turns
  const snapshot = snapshots.get(String(target.id)) ?? target.diff
  const items = itemChanges(target)
  const changes = typeof snapshot === 'string' ? parseDiff(cwd, snapshot) : items.map(item => changeFromItem(cwd, item))
  if (!changes.length) throw new Error(missingPatch)
  const paths = new Set(changes.map(change => change.path))
  if (typeof snapshot === 'string' && paths.size !== changes.length) throw new Error(missingPatch)
  if (items.length && items.some(item => !paths.has(checkedPath(cwd, item.path)))) throw new Error(missingPatch)
  for (const turn of later) {
    const changes = itemChanges(turn)
    const snapshot = snapshots.get(String(turn.id)) ?? turn.diff
    const files = changes.flatMap(item => [item.path, record(item.kind).move_path, record(item.kind).movePath])
    if (typeof snapshot === 'string' && snapshot) files.push(...parseDiff(cwd, snapshot).map(change => change.path))
    if (files.some(file => file && paths.has(checkedPath(cwd, file)))) {
      throw new Error('后续回合也修改了这些文件，无法安全撤销。')
    }
  }
  return changes
}

function patchLines(text: string, sign: string): string {
  return linesOf(text).map(line => sign + line + (line.endsWith('\n') ? '' : '\n\\ No newline at end of file\n')).join('')
}

function range(text: string): string {
  return text ? '1,' + linesOf(text).length : '0,0'
}

function fullPatch(path: string, original: string | null, current: string | null, mode: string): string {
  if (original === current) throw new Error(missingPatch)
  const lines = ['diff --git a/' + path + ' b/' + path]
  if (original === null) lines.push('new file mode ' + mode)
  if (current === null) lines.push('deleted file mode ' + mode)
  if (!original && !current) return lines.join('\n') + '\n'
  lines.push(original === null ? '--- /dev/null' : '--- a/' + path + '\t')
  lines.push(current === null ? '+++ /dev/null' : '+++ b/' + path + '\t')
  lines.push('@@ -' + range(original ?? '') + ' +' + range(current ?? '') + ' @@')
  return lines.join('\n') + '\n' + patchLines(original ?? '', '-') + patchLines(current ?? '', '+')
}

async function inspectPath(cwd: string, path: string) {
  let cursor = cwd
  for (const part of path.split('/')) {
    cursor = join(cursor, part)
    const info = await lstat(cursor).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!info) return null
    if (cursor === join(cwd, path)) {
      if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes) throw new Error(invalidPath)
      return info
    }
    if (!info.isDirectory()) throw new Error(invalidPath)
  }
  throw new Error(invalidPath)
}

async function preparePatch(cwd: string, path: string, changes: Change[]) {
  const info = await inspectPath(cwd, path)
  const mode = info ? (info.mode & 0o111 ? '100755' : '100644') : changes.at(-1)?.mode ?? '100644'
  const current = info ? await readFile(join(cwd, path), 'utf8') : null
  if (current?.includes('\0') || current?.includes('\uFFFD')) throw new Error(missingPatch)
  let original = current
  for (const change of changes.reverse()) {
    if ((original === null) !== (change.kind === 'delete') || (change.mode && change.mode !== mode)) throw new Error(conflict)
    if (change.content !== undefined && change.kind === 'add' && change.content !== original) throw new Error(conflict)
    const text = change.content ?? reverseHunks(change, original ?? '')
    original = change.kind === 'add' ? null : text
  }
  return { info, patch: fullPatch(path, original, current, mode) }
}

function applyReverse(cwd: string, patch: string, check: boolean): Promise<string> {
  const args = ['--git-dir', devNull, '--work-tree', cwd, 'apply', '--reverse', '--no-unsafe-paths', '--no-ignore-whitespace', '--whitespace=nowarn']
  if (check) args.push('--check', '--numstat', '-z')
  return new Promise((resolve, reject) => {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' }
    const child = execFile('git', [...args, '-'], { cwd, env, timeout: 15_000, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(new Error(error.code === 'ENOENT' ? '未找到 Git，无法撤销。' : conflict))
      else resolve(stdout)
    })
    child.stdin?.on('error', () => reject(new Error(conflict)))
    child.stdin?.end(patch)
  })
}

function applyForward(cwd: string, patch: string, check: boolean): Promise<string> {
  const args = ['--git-dir', devNull, '--work-tree', cwd, 'apply', '--no-unsafe-paths', '--no-ignore-whitespace', '--whitespace=nowarn']
  if (check) args.push('--check', '--numstat', '-z')
  return new Promise((resolve, reject) => {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' }
    const child = execFile('git', [...args, '-'], { cwd, env, timeout: 15_000, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(new Error(error.code === 'ENOENT' ? '未找到 Git，无法恢复。' : conflict))
      else resolve(stdout)
    })
    child.stdin?.on('error', () => reject(new Error(conflict)))
    child.stdin?.end(patch)
  })
}

async function revertChanges(cwd: string, changes: Change[]) {
  const grouped = new Map<string, Change[]>()
  for (const change of changes) {
    const group = grouped.get(change.path) ?? []
    group.push(change)
    grouped.set(change.path, group)
  }
  const patches = new Map<string, Awaited<ReturnType<typeof preparePatch>>>()
  let size = 0
  for (const [path, group] of grouped) {
    const prepared = await preparePatch(cwd, path, group)
    size += Buffer.byteLength(prepared.patch)
    if (size > maxBytes) throw new Error('本回合变更太大，无法安全撤销。')
    patches.set(path, prepared)
  }
  const patch = [...patches.values()].map(entry => entry.patch).join('')
  const stats = await applyReverse(cwd, patch, true)
  const files = stats.split('\0').filter(Boolean).map(line => line.split('\t')[2])
  if (files.length !== patches.size || new Set(files).size !== files.length || files.some(file => !patches.has(file))) {
    throw new Error(invalidPath)
  }
  if (await realpath(cwd) !== cwd) throw new Error(invalidPath)
  for (const [path, { info }] of patches) {
    const verified = await inspectPath(cwd, path)
    if (info?.ino !== verified?.ino || info?.ctimeMs !== verified?.ctimeMs) throw new Error(conflict)
  }
  await applyReverse(cwd, patch, false)
  return { revertedPaths: [...patches.keys()], forwardPatch: patch }
}

const processedTurns = new WeakMap<UndoSource, Set<string>>()
const reapplyPatches = new WeakMap<UndoSource, Map<string, ReapplyPatch>>()
let reverting = false

function validatedIds(params: unknown): { threadId: string; turnId: string } {
  const args = record(params)
  const { threadId, turnId } = args
  if (typeof threadId !== 'string' || !threadId.trim() || typeof turnId !== 'string' || !turnId.trim()
    || Object.keys(args).some(key => key !== 'threadId' && key !== 'turnId')) {
    throw new Error('仅接受会话和回合标识。')
  }
  return { threadId, turnId }
}

async function readTurnForAction(source: UndoSource, threadId: string, turnId: string): Promise<string> {
  const response = record(await source.rpc('thread/read', { threadId, includeTurns: true }))
  const thread = record(response.thread)
  const turns = Array.isArray(thread.turns) ? thread.turns.map(record) : []
  const target = turns.find(turn => turn.id === turnId)
  if (thread.id !== threadId || !target || turns.filter(turn => turn.id === turnId).length !== 1) {
    throw new Error('找不到对应的会话或回合。')
  }
  if (target.status !== 'completed' || record(thread.status).type === 'active'
    || turns.some(turn => turn.status === 'inProgress')) throw new Error('请在回合完成后再恢复。')
  if (typeof thread.cwd !== 'string' || !isAbsolute(thread.cwd)) throw new Error(invalidPath)
  const cwd = await realpath(thread.cwd)
  if (cwd !== resolve(thread.cwd) || cwd === resolve(cwd, '..') || !(await lstat(cwd)).isDirectory()) throw new Error(invalidPath)
  if (target.cwd != null && target.cwd !== cwd) throw new Error(invalidPath)
  return cwd
}

export async function undoTurnFiles(source: UndoSource, params: unknown): Promise<{ revertedPaths: string[] }> {
  const { threadId, turnId } = validatedIds(params)
  if (reverting) throw new Error('正在撤销文件改动，请稍后重试。')
  const processed = processedTurns.get(source) ?? new Set<string>()
  const key = JSON.stringify([threadId, turnId])
  if (processed.has(key)) throw new Error('此回合已撤销。')
  reverting = true
  try {
    const response = record(await source.rpc('thread/read', { threadId, includeTurns: true }))
    const thread = record(response.thread)
    const turns = Array.isArray(thread.turns) ? thread.turns.map(record) : []
    const target = turns.findIndex(turn => turn.id === turnId)
    if (thread.id !== threadId || target < 0 || turns.filter(turn => turn.id === turnId).length !== 1) {
      throw new Error('找不到对应的会话或回合。')
    }
    if (turns[target].status !== 'completed' || record(thread.status).type === 'active'
      || turns.some(turn => turn.status === 'inProgress')) throw new Error('请在回合完成后再撤销。')
    if (typeof thread.cwd !== 'string' || !isAbsolute(thread.cwd)) throw new Error(invalidPath)
    const cwd = await realpath(thread.cwd)
    if (cwd !== resolve(thread.cwd) || cwd === resolve(cwd, '..') || !(await lstat(cwd)).isDirectory()) throw new Error(invalidPath)
    if (turns[target].cwd != null && turns[target].cwd !== cwd) throw new Error(invalidPath)
    const changes = selectChanges(source, threadId, cwd, turns.slice(target))
    const result = await revertChanges(cwd, changes)
    const patches = reapplyPatches.get(source) ?? new Map<string, ReapplyPatch>()
    patches.set(key, { cwd, patch: result.forwardPatch, paths: result.revertedPaths })
    reapplyPatches.set(source, patches)
    processed.add(key)
    processedTurns.set(source, processed)
    return { revertedPaths: result.revertedPaths }
  } finally {
    reverting = false
  }
}

export async function reapplyTurnFiles(source: UndoSource, params: unknown): Promise<{ reappliedPaths: string[] }> {
  const { threadId, turnId } = validatedIds(params)
  if (reverting) throw new Error('正在恢复文件改动，请稍后重试。')
  const key = JSON.stringify([threadId, turnId])
  const patch = reapplyPatches.get(source)?.get(key)
  if (!patch) throw new Error('此回合没有可恢复的文件改动。')
  reverting = true
  try {
    const cwd = await readTurnForAction(source, threadId, turnId)
    if (cwd !== patch.cwd) throw new Error(invalidPath)
    await applyForward(patch.cwd, patch.patch, true)
    await applyForward(patch.cwd, patch.patch, false)
    processedTurns.get(source)?.delete(key)
    return { reappliedPaths: patch.paths }
  } finally {
    reverting = false
  }
}
