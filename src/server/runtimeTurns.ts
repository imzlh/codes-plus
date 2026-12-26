import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type RuntimeTurn = { threadId: string; turnId: string; pid: number; finishedAt?: number }
const recordLimit = 128
const finishedTurnTtlMs = 60_000

export class RuntimeTurns {
  private readonly file: string

  constructor(codexHome: string) {
    this.file = join(codexHome, 'codes-runtime-turns.json')
  }

  private read(now = Date.now()): RuntimeTurn[] {
    try {
      const data: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      if (!Array.isArray(data)) return []
      return data.slice(-recordLimit * 2).filter((row) => row && typeof row.threadId === 'string'
        && typeof row.turnId === 'string' && Number.isSafeInteger(row.pid) && row.pid > 0
        && (row.finishedAt === undefined || (Number.isFinite(row.finishedAt)
          && row.finishedAt <= now && row.finishedAt > now - finishedTurnTtlMs)))
    } catch {
      return []
    }
  }

  private save(turns: RuntimeTurn[]): void {
    const temporary = this.file + '.' + process.pid + '.tmp'
    try {
      const active = turns.filter((row) => row.finishedAt === undefined).slice(-recordLimit)
      const finished = turns.filter((row) => row.finishedAt !== undefined).slice(-recordLimit)
      writeFileSync(temporary, JSON.stringify([...active, ...finished]), { encoding: 'utf8', mode: 0o600 })
      renameSync(temporary, this.file)
    } catch {
      try { rmSync(temporary, { force: true }) } catch { return }
    }
  }

  start(threadId: string, turnId: string, pid: number | undefined): void {
    if (!threadId || !turnId || !pid) return
    const turns = this.read()
    if (turns.some((row) => row.threadId === threadId && row.turnId === turnId && row.finishedAt !== undefined)) return
    const retained = turns.filter((row) => row.threadId !== threadId || row.finishedAt !== undefined)
    this.save([...retained, { threadId, turnId, pid }])
  }

  finish(threadId: string, turnId: string): void {
    if (!threadId || !turnId) return
    const finishedAt = Date.now()
    const turns = this.read(finishedAt)
    const owner = turns.find((row) => row.threadId === threadId && row.turnId === turnId)
    if (!owner || owner.finishedAt !== undefined) return
    this.save([...turns.filter((row) => row !== owner), { ...owner, finishedAt }])
  }

  hasExited(threadId: string, turnId: string): boolean {
    if (!threadId || !turnId) return false
    const owner = this.read().find((row) => row.threadId === threadId && row.turnId === turnId)
    if (!owner || owner.finishedAt !== undefined) return false
    try {
      process.kill(owner.pid, 0)
      return false
    } catch (error) {
      return (error as NodeJS.ErrnoException)?.code === 'ESRCH'
    }
  }

  isTracked(threadId: string, turnId: string): boolean {
    if (!threadId || !turnId) return false
    return this.read().some((row) => row.threadId === threadId && row.turnId === turnId)
  }
}
