import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GoalRetryLinksStore, MAX_GOAL_RETRY_LINKS, type GoalRetryLink } from './goalRetryLinksStore'

const temporaryHomes: string[] = []

async function home(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'codes-goal-retry-store-'))
  temporaryHomes.push(path)
  return path
}

function directory(path: string, threadId = 'thread'): string {
  return join(path, 'codes-goal-retry-links-v1', `t-${Buffer.from(threadId).toString('base64url')}`)
}

function recordPath(path: string, failedTurnId: string, threadId = 'thread'): string {
  return join(directory(path, threadId), `f-${Buffer.from(failedTurnId).toString('base64url')}.json`)
}

function lockPath(path: string, threadId = 'thread'): string {
  return join(path, 'codes-goal-retry-links-v1', `.lock-t-${Buffer.from(threadId).toString('base64url')}.sqlite`)
}

async function rawLink(path: string, failedTurnId: string, resumedTurnId: string, threadId = 'thread'): Promise<void> {
  await mkdir(directory(path, threadId), { recursive: true })
  await writeFile(recordPath(path, failedTurnId, threadId), JSON.stringify({ failedTurnId, resumedTurnId }))
}

async function child(code: string, args: string[]): Promise<string> {
  return new Promise((resolveResult, reject) => {
    const process = spawn('bun', ['--eval', code, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let errors = ''
    process.stdout.setEncoding('utf8').on('data', value => { out += value })
    process.stderr.setEncoding('utf8').on('data', value => { errors += value })
    process.once('error', reject)
    process.once('exit', code => code === 0 ? resolveResult(out) : reject(new Error(`Bun child ${code}: ${errors}`)))
  })
}

afterEach(async () => {
  await Promise.all(temporaryHomes.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('durable Goal retry links', () => {
  it('does no constructor I/O and restores a private, exact chain in a new store', async () => {
    const path = await home()
    const store = new GoalRetryLinksStore(path)
    expect(await readdir(path)).toEqual([])
    expect(await store.list('thread')).toEqual([])
    expect(await readdir(path)).toEqual([])
    expect(await store.record('thread', 'failed', 'resumed')).toBe(true)
    expect(await store.record('thread', 'resumed', 'finished')).toBe(true)
    expect(await new GoalRetryLinksStore(path).list('thread')).toEqual([
      { failedTurnId: 'failed', resumedTurnId: 'resumed' },
      { failedTurnId: 'resumed', resumedTurnId: 'finished' },
    ])
    expect(JSON.parse(await readFile(recordPath(path, 'failed'), 'utf8'))).toEqual({ failedTurnId: 'failed', resumedTurnId: 'resumed' })
    expect((await stat(directory(path))).mode & 0o777).toBe(0o700)
    expect((await stat(recordPath(path, 'failed'))).mode & 0o777).toBe(0o600)
    expect((await stat(lockPath(path))).mode & 0o777).toBe(0o600)
    expect((await readdir(directory(path))).every(name => name.endsWith('.json'))).toBe(true)
  })

  it('keeps the first association immutable and rejects branches and cycles', async () => {
    const path = await home()
    const store = new GoalRetryLinksStore(path)
    expect(await store.record('thread', 'a', 'b')).toBe(true)
    const before = await stat(recordPath(path, 'a'))
    expect(await store.record('thread', 'a', 'b')).toBe(true)
    expect(await store.record('thread', 'a', 'other')).toBe(false)
    expect(await store.record('thread', 'other', 'b')).toBe(false)
    expect(await store.record('thread', 'b', 'a')).toBe(false)
    expect((await stat(recordPath(path, 'a'))).mtimeMs).toBe(before.mtimeMs)
    expect(await store.list('thread')).toEqual([{ failedTurnId: 'a', resumedTurnId: 'b' }])
  })

  it('isolates threads, handles the full ID limit and rejects invalid paths before writes', async () => {
    const path = await home()
    const store = new GoalRetryLinksStore(path)
    for (const id of ['', '../escape', 'bad/id', 'bad:id', 'contains space', 'a'.repeat(129)]) {
      expect(await store.record(id, 'a', 'b')).toBe(false)
      expect(await store.record('thread', id, 'b')).toBe(false)
      expect(await store.record('thread', 'a', id)).toBe(false)
      expect(await store.list(id)).toEqual([])
      await store.clear(id)
    }
    expect(await readdir(path)).toEqual([])
    expect(await store.record('thread', 'same', 'same')).toBe(false)
    expect(await store.record('t'.repeat(128), 'f'.repeat(128), 'r'.repeat(128))).toBe(true)
    expect(await store.record('.', '..', 'after')).toBe(true)
    expect(await store.list('.')).toEqual([{ failedTurnId: '..', resumedTurnId: 'after' }])
    expect(await store.list('thread')).toEqual([])
  })

  it('skips corrupt, oversized, mismatched, symlink and non-file records without replacing them', async () => {
    const path = await home()
    const store = new GoalRetryLinksStore(path)
    expect(await store.record('thread', 'healthy', 'healthy-next')).toBe(true)
    await writeFile(recordPath(path, 'corrupt'), '{')
    await writeFile(recordPath(path, 'oversized'), 'x'.repeat(513))
    await writeFile(recordPath(path, 'mismatch'), JSON.stringify({ failedTurnId: 'other', resumedTurnId: 'next' }))
    await writeFile(recordPath(path, 'extra'), JSON.stringify({ failedTurnId: 'extra', resumedTurnId: 'next', private: 'no' }))
    await mkdir(recordPath(path, 'directory'))
    const target = join(path, 'unrelated.json')
    await writeFile(target, JSON.stringify({ failedTurnId: 'symlink', resumedTurnId: 'outside' }))
    await symlink(target, recordPath(path, 'symlink'))
    expect(await store.list('thread')).toEqual([{ failedTurnId: 'healthy', resumedTurnId: 'healthy-next' }])
    expect(await store.record('thread', 'corrupt', 'replaced')).toBe(false)
    expect(await readFile(recordPath(path, 'corrupt'), 'utf8')).toBe('{')
    expect(await readFile(target, 'utf8')).toContain('outside')
  })

  it('does not follow a symlink storage root or thread directory', async () => {
    const path = await home()
    const outside = await home()
    await mkdir(join(path, 'codes-goal-retry-links-v1'), { recursive: true })
    await symlink(outside, directory(path))
    const store = new GoalRetryLinksStore(path)
    expect(await store.record('thread', 'a', 'b')).toBe(false)
    expect(await store.list('thread')).toEqual([])
    await store.clear('thread')
    expect(await readdir(outside)).toEqual([])
    await rm(join(path, 'codes-goal-retry-links-v1'), { recursive: true })
    await symlink(outside, join(path, 'codes-goal-retry-links-v1'))
    expect(await store.record('thread', 'a', 'b')).toBe(false)
    expect(await store.list('thread')).toEqual([])
    await store.clear('thread')
    expect(await readdir(outside)).toEqual([])
  })

  it('rejects whole ambiguous components from independently published records', async () => {
    const path = await home()
    const store = new GoalRetryLinksStore(path)
    for (const [failed, resumed] of [['a', 'b'], ['b', 'a'], ['c', 'shared'], ['d', 'shared'], ['before-c', 'c'], ['good', 'good-next']]) {
      await rawLink(path, failed, resumed)
    }
    expect(await store.list('thread')).toEqual([{ failedTurnId: 'good', resumedTurnId: 'good-next' }])
    expect(await store.record('thread', 'a', 'b')).toBe(false)
  })

  it('evicts deterministic oldest records at the bound without changing other threads', async () => {
    const path = await home()
    const store = new GoalRetryLinksStore(path)
    await store.record('other', 'retained', 'next')
    await mkdir(directory(path), { recursive: true })
    await Promise.all(Array.from({ length: MAX_GOAL_RETRY_LINKS }, async (_, index) => {
      const failed = `failed-${index}`
      await rawLink(path, failed, `resumed-${index}`)
      await utimes(recordPath(path, failed), 1_700_000_000 + index, 1_700_000_000 + index)
    }))
    expect(await store.record('thread', 'newest', 'newest-next')).toBe(true)
    const links = await store.list('thread')
    expect(links).toHaveLength(MAX_GOAL_RETRY_LINKS)
    expect(links.some(link => link.failedTurnId === 'failed-0')).toBe(false)
    expect(links.at(-1)).toEqual({ failedTurnId: 'newest', resumedTurnId: 'newest-next' })
    expect((await readdir(directory(path))).filter(name => name.endsWith('.json'))).toHaveLength(MAX_GOAL_RETRY_LINKS)
    expect(await store.list('other')).toEqual([{ failedTurnId: 'retained', resumedTurnId: 'next' }])
  }, 30_000)

  it('retains ambiguous evidence when the oldest records must be evicted', async () => {
    const path = await home()
    const store = new GoalRetryLinksStore(path)
    // A previous independent publisher may have left a cycle or a shared
    // successor. Pruning just the oldest edge would make the rest seem valid.
    for (const [failed, resumed] of [['cycle-a', 'cycle-b'], ['cycle-b', 'cycle-a'], ['join-a', 'shared'], ['join-b', 'shared']]) {
      await rawLink(path, failed, resumed)
      await utimes(recordPath(path, failed), 1_600_000_000, 1_600_000_000)
    }
    await Promise.all(Array.from({ length: MAX_GOAL_RETRY_LINKS - 4 }, async (_, index) => {
      await rawLink(path, `safe-${index}`, `next-${index}`)
      await utimes(recordPath(path, `safe-${index}`), 1_700_000_000 + index, 1_700_000_000 + index)
    }))
    expect(await store.record('thread', 'newest', 'newest-next')).toBe(true)
    const links = await new GoalRetryLinksStore(path).list('thread')
    expect(links).toHaveLength(MAX_GOAL_RETRY_LINKS - 4)
    expect(links.some(link => /^(cycle|join)-/u.test(link.failedTurnId))).toBe(false)
    expect(links.some(link => link.failedTurnId === 'safe-0')).toBe(false)
    expect(links).toContainEqual({ failedTurnId: 'newest', resumedTurnId: 'newest-next' })
    const files = await readdir(directory(path))
    expect(files.filter(name => name.endsWith('.json'))).toHaveLength(MAX_GOAL_RETRY_LINKS)
    for (const failed of ['cycle-a', 'cycle-b', 'join-a', 'join-b']) expect(files).toContain(recordPath(path, failed).split('/').at(-1))
  }, 30_000)

  it('refuses a new association when the bound is occupied by conflict evidence', async () => {
    const path = await home()
    await Promise.all(Array.from({ length: MAX_GOAL_RETRY_LINKS / 2 }, async (_, index) => {
      await rawLink(path, `a-${index}`, `b-${index}`)
      await rawLink(path, `b-${index}`, `a-${index}`)
    }))
    const store = new GoalRetryLinksStore(path)
    expect(await store.list('thread')).toEqual([])
    expect(await store.record('thread', 'would-overflow', 'next')).toBe(false)
    expect(await readdir(directory(path))).toHaveLength(MAX_GOAL_RETRY_LINKS)
    expect(await store.list('thread')).toEqual([])
  }, 30_000)

  it('fails closed for an oversized directory rather than accepting an arbitrary prefix', async () => {
    const path = await home()
    const store = new GoalRetryLinksStore(path)
    await store.record('thread', 'valid', 'next')
    await Promise.all(Array.from({ length: MAX_GOAL_RETRY_LINKS * 4 }, (_, index) => writeFile(join(directory(path), `unexpected-${index}`), '')))
    expect(await store.list('thread')).toEqual([])
    expect(await store.record('thread', 'another', 'turn')).toBe(false)
  })

  it('clears only one thread and orders local pending writes before its cleanup', async () => {
    const path = await home()
    const store = new GoalRetryLinksStore(path)
    await store.record('other', 'kept', 'next')
    const record = store.record('thread', 'before-clear', 'next')
    const clear = store.clear('thread')
    expect(await record).toBe(true)
    await clear
    expect(await new GoalRetryLinksStore(path).list('thread')).toEqual([])
    expect(await store.list('other')).toEqual([{ failedTurnId: 'kept', resumedTurnId: 'next' }])
    expect(await store.record('thread', 'after-clear', 'next')).toBe(true)
  })

  it('rejects a symlink or nonregular lock database without following it', async () => {
    const path = await home()
    const outside = join(path, 'outside')
    await writeFile(outside, 'do not open')
    await mkdir(join(path, 'codes-goal-retry-links-v1'), { mode: 0o700 })
    await symlink(outside, lockPath(path))
    const store = new GoalRetryLinksStore(path)
    expect(await store.record('thread', 'a', 'b')).toBe(false)
    expect(await readFile(outside, 'utf8')).toBe('do not open')
    await rm(lockPath(path))
    await mkdir(lockPath(path))
    expect(await store.record('thread', 'a', 'b')).toBe(false)
    expect(await store.list('thread')).toEqual([])
  })

  it('releases a native writer transaction when a real child process is killed', async () => {
    const path = await home()
    const store = new GoalRetryLinksStore(path)
    expect(await store.record('thread', 'kept', 'next')).toBe(true)
    const writer = spawn('bun', ['--eval', `
      const { Database } = await import('bun:sqlite');
      const database = new Database(process.argv[1]);
      database.exec('BEGIN IMMEDIATE');
      console.log('locked');
      setInterval(() => database.query('SELECT 1').get(), 1000);
    `, lockPath(path)], { stdio: ['ignore', 'pipe', 'pipe'] })
    let errors = ''
    writer.stderr.setEncoding('utf8').on('data', value => { errors += value })
    const exited = new Promise<void>((resolveExit, reject) => {
      writer.once('error', reject)
      writer.once('exit', () => resolveExit())
    })
    try {
      await new Promise<void>((resolveReady, reject) => {
        writer.stdout.setEncoding('utf8').on('data', value => { if (value.includes('locked')) resolveReady() })
        writer.once('error', reject)
        writer.once('exit', () => reject(new Error(`Lock child exited before readiness: ${errors}`)))
      })
      expect(await store.list('thread')).toEqual([{ failedTurnId: 'kept', resumedTurnId: 'next' }])
      expect(await store.record('thread', 'blocked', 'later')).toBe(false)
      writer.kill('SIGKILL')
      await exited
      const module = resolve('src/server/goalRetryLinksStore.ts')
      const result = await child(`
        const { GoalRetryLinksStore } = await import(process.argv[1]);
        const store = new GoalRetryLinksStore(process.argv[2]);
        console.log(JSON.stringify(await store.record('thread', 'after-kill', 'later')));
      `, [module, path])
      expect(JSON.parse(result.trim())).toBe(true)
      expect(await new GoalRetryLinksStore(path).list('thread')).toEqual([
        { failedTurnId: 'kept', resumedTurnId: 'next' },
        { failedTurnId: 'after-kill', resumedTurnId: 'later' },
      ])
    } finally {
      writer.kill('SIGKILL')
      await exited
    }
  }, 15_000)

  it('waits for a temporary Bun writer lock before confirming a retry link', async () => {
    const path = await home()
    const store = new GoalRetryLinksStore(path)
    expect(await store.record('thread', 'kept', 'next')).toBe(true)
    const writer = spawn('bun', ['--eval', `
      const { Database } = await import('bun:sqlite');
      const database = new Database(process.argv[1]);
      database.exec('BEGIN IMMEDIATE');
      console.log('locked');
      await Bun.stdin.text();
      database.exec('ROLLBACK');
      database.close();
    `, lockPath(path)])
    const exited = new Promise<number | null>((resolveExit, reject) => {
      writer.once('error', reject)
      writer.once('exit', resolveExit)
    })
    try {
      await Promise.race([
        new Promise<void>(ready => writer.stdout.setEncoding('utf8').on('data', chunk => {
          if (chunk.includes('locked')) ready()
        })),
        exited.then(code => { throw new Error('Lock holder exited before readiness: ' + code) }),
      ])
      let settled = false
      const pending = store.record('thread', 'waiting', 'resumed').finally(() => { settled = true })
      // Hold past the old one-second retry window, starting only once the
      // transaction is open. The child cannot release until we close stdin.
      await new Promise(resolveWait => setTimeout(resolveWait, 1600))
      const settledWhileLocked = settled
      const during = await store.list('thread')
      writer.stdin.end()
      expect(await exited).toBe(0)
      expect(await pending).toBe(true)
      expect(settledWhileLocked).toBe(false)
      expect(during).toEqual([{ failedTurnId: 'kept', resumedTurnId: 'next' }])
      expect(await store.record('thread', 'waiting', 'conflicting')).toBe(false)
      expect(await new GoalRetryLinksStore(path).list('thread')).toEqual([
        { failedTurnId: 'kept', resumedTurnId: 'next' },
        { failedTurnId: 'waiting', resumedTurnId: 'resumed' },
      ])
    } finally {
      if (writer.exitCode === null) writer.kill('SIGKILL')
      await exited
    }
  }, 15_000)

  it('keeps writes from two actual Bun processes and arbitrates the same failed turn once', async () => {
    const path = await home()
    const module = resolve('src/server/goalRetryLinksStore.ts')
    const code = `
      const { GoalRetryLinksStore } = await import(process.argv[1]);
      const store = new GoalRetryLinksStore(process.argv[2]);
      const prefix = process.argv[3];
      const results = [];
      for (let i = 0; i < 12; i++) results.push(await store.record('thread', prefix + i, prefix + 'next-' + i));
      const won = await store.record('thread', 'contested', prefix + 'winner');
      console.log(JSON.stringify({ results, won }));
    `
    const results = await Promise.all([child(code, [module, path, 'left-']), child(code, [module, path, 'right-'])])
    const outcomes = results.map(result => JSON.parse(result.trim()) as { results: boolean[]; won: boolean })
    expect(outcomes.every(result => result.results.every(Boolean))).toBe(true)
    expect(outcomes.filter(result => result.won)).toHaveLength(1)
    const links = await new GoalRetryLinksStore(path).list('thread')
    expect(links).toHaveLength(25)
    for (const prefix of ['left-', 'right-']) {
      for (let index = 0; index < 12; index++) expect(links).toContainEqual({ failedTurnId: prefix + index, resumedTurnId: prefix + 'next-' + index })
    }
    expect(links.filter(link => link.failedTurnId === 'contested')).toHaveLength(1)
    expect((await readdir(directory(path))).some(name => name.startsWith('.tmp-'))).toBe(false)
  }, 15_000)

  it('never confirms two conflicting edges from independent writer processes', async () => {
    const path = await home()
    const module = resolve('src/server/goalRetryLinksStore.ts')
    const code = `
      const { GoalRetryLinksStore } = await import(process.argv[1]);
      const store = new GoalRetryLinksStore(process.argv[2]);
      const failed = process.argv[3], resumed = process.argv[4];
      console.log(JSON.stringify(await store.record('thread', failed, resumed)));
    `
    const results = await Promise.all([
      child(code, [module, path, 'a', 'b']),
      child(code, [module, path, 'b', 'a']),
    ])
    expect(results.filter(result => JSON.parse(result.trim()) === true)).toHaveLength(1)
    expect(await new GoalRetryLinksStore(path).list('thread')).toHaveLength(1)
    expect((await readdir(join(path, 'codes-goal-retry-links-v1'))).sort()).toEqual([
      `.lock-t-${Buffer.from('thread').toString('base64url')}.sqlite`,
      `t-${Buffer.from('thread').toString('base64url')}`,
    ])
  }, 15_000)

  it('never reads partial publication while another process writes complete records', async () => {
    const path = await home()
    const module = resolve('src/server/goalRetryLinksStore.ts')
    const code = `
      const { GoalRetryLinksStore } = await import(process.argv[1]);
      const store = new GoalRetryLinksStore(process.argv[2]);
      for (let i = 0; i < 20; i++) {
        if (!await store.record('thread', 'failure-' + i, 'resume-' + i)) throw Error('record failed');
      }
    `
    let complete = false
    const writing = child(code, [module, path]).finally(() => { complete = true })
    const store = new GoalRetryLinksStore(path)
    while (!complete) {
      const links = await store.list('thread')
      for (const row of links) expect(row).toEqual({ failedTurnId: expect.stringMatching(/^failure-\d+$/u), resumedTurnId: expect.stringMatching(/^resume-\d+$/u) })
      await new Promise(resolveTick => setTimeout(resolveTick, 1))
    }
    await writing
    expect(await store.list('thread')).toHaveLength(20)
  }, 15_000)
})
