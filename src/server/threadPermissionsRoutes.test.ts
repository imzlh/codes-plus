import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleThreadPermissionsRoutes, type ThreadPermissionsRouteContext } from './threadPermissionsRoutes'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function rollout(lines: unknown[]): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'codes-thread-permissions-'))
  temporaryDirectories.push(directory)
  const path = join(directory, 'rollout.jsonl')
  await writeFile(path, lines.map((line) => typeof line === 'string' ? line : JSON.stringify(line)).join('\n'))
  return path
}

async function request(
  context: ThreadPermissionsRouteContext,
  path = '/codex-api/thread-permissions?threadId=thread-1',
  method = 'GET',
): Promise<{ handled: boolean; statusCode: number; payload: any }> {
  const req = { method } as IncomingMessage
  const res = {
    statusCode: 200,
    body: '',
    setHeader: vi.fn(),
    end(value?: string): void { this.body = value ?? '' },
  }
  const handled = await handleThreadPermissionsRoutes(req, res as unknown as ServerResponse, new URL(path, 'http://localhost'), context)
  return { handled, statusCode: res.statusCode, payload: res.body ? JSON.parse(res.body) : null }
}

describe('thread permissions route', () => {
  it('reads the latest current turn context and returns only normalized permission fields', async () => {
    const path = await rollout([
      { type: 'turn_context', payload: { approval_policy: 'never', sandbox_policy: { type: 'danger-full-access' } } },
      { type: 'response_item', payload: { type: 'reasoning', content: ['never expose raw transcript material'] } },
      { type: 'turn_context', payload: {
        approval_policy: { granular: { sandbox_approval: true, rules: false, skill_approval: true, request_permissions: true, mcp_elicitations: false, secret: 'not-returned' } },
        sandbox_policy: { type: 'workspace-write', writable_roots: ['/tmp/project', '/tmp/project', 'relative-root'], network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: false, unexpected: 'not-returned' },
        permissions: ':workspace',
        private_payload: 'not-returned',
      } },
    ])
    const rpc = vi.fn(async () => ({ thread: { path, cwd: '/tmp/project' } }))
    const result = await request({ rpc })
    expect(result).toEqual({
      handled: true,
      statusCode: 200,
      payload: {
        settings: {
          approvalPolicy: { granular: { sandbox_approval: true, rules: false, skill_approval: true, request_permissions: true, mcp_elicitations: false } },
          sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/tmp/project'], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: false },
          activePermissionProfile: { id: ':workspace', extends: null },
        },
        source: 'thread',
      },
    })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('thread/read', { threadId: 'thread-1', includeTurns: false })
    expect(JSON.stringify(result)).not.toContain('not-returned')
    expect(JSON.stringify(result)).not.toContain('transcript')
  })

  it('preserves a complete first rollout line and reads a bounded tail of a large rollout', async () => {
    const firstLinePath = await rollout([{ type: 'turn_context', payload: { approval_policy: 'on-request', sandbox_policy: { type: 'read-only', network_access: false } } }])
    const first = await request({ rpc: async () => ({ thread: { path: firstLinePath, cwd: '/tmp/project' } }) })
    expect(first.payload).toMatchObject({ source: 'thread', settings: { approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' } } })

    const largePath = await rollout([
      JSON.stringify({ type: 'response_item', payload: { content: 'x'.repeat(4 * 1024 * 1024 + 50) } }),
      { type: 'turn_context', payload: { approval_policy: 'untrusted', sandbox_policy: { type: 'read-only', network_access: true } } },
    ])
    const large = await request({ rpc: async () => ({ thread: { path: largePath, cwd: '/tmp/project' } }) })
    expect(large.payload).toEqual({
      settings: { approvalPolicy: 'untrusted', sandboxPolicy: { type: 'readOnly', networkAccess: true }, activePermissionProfile: null },
      source: 'thread',
    })
  })

  it('reports an unloaded thread without acquiring a writer and retains the automatic approval reviewer', async () => {
    const path = await rollout([{ type: 'turn_context', payload: {
      approval_policy: 'on-request', approvals_reviewer: 'auto_review', permissions: ':workspace',
      sandbox_policy: { type: 'workspace-write', network_access: false },
    } }])
    const rpc = vi.fn(async () => ({ thread: { path, cwd: '/tmp/project', status: { type: 'notLoaded' } } }))
    const result = await request({ rpc })
    expect(result.payload).toMatchObject({ unloaded: true, settings: { approvalsReviewer: 'auto_review', activePermissionProfile: { id: ':workspace' } } })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('thread/read', { threadId: 'thread-1', includeTurns: false })
  })

  it('uses scoped effective config when the latest context cannot be normalized', async () => {
    const path = await rollout([
      { type: 'turn_context', payload: { approval_policy: 'never', sandbox_policy: { type: 'danger-full-access' } } },
      { type: 'turn_context', payload: { approval_policy: 'not-a-policy', sandbox_policy: { type: 'not-a-sandbox' } } },
    ])
    const rpc = vi.fn(async (method) => method === 'thread/read'
      ? { thread: { path, cwd: '/tmp/project' } }
      : { config: { approval_policy: 'on-request', sandbox_mode: 'workspace-write', sandbox_workspace_write: { writable_roots: ['/tmp/output'], network_access: true, exclude_tmpdir_env_var: false, exclude_slash_tmp: true }, instructions: 'not-returned' } })
    const result = await request({ rpc })
    expect(result.payload).toEqual({
      settings: {
        approvalPolicy: 'on-request',
        sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/tmp/project', '/tmp/output'], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: true },
        activePermissionProfile: null,
      },
      source: 'config',
    })
    expect(rpc).toHaveBeenNthCalledWith(2, 'config/read', { cwd: '/tmp/project', includeLayers: false })
    expect(rpc.mock.calls.some(([method]) => method === 'thread/resume' || method === 'thread/settings/update')).toBe(false)
    expect(JSON.stringify(result)).not.toContain('not-returned')
  })

  it('falls back without guessing missing config permissions or returning unknown profile payloads', async () => {
    const rpc = vi.fn(async (method) => method === 'thread/read'
      ? { thread: { path: '/does/not/exist', cwd: '/tmp/project' } }
      : { config: { model: 'test-model', approval_policy: 'on-failure', sandbox_mode: 'unknown', default_permissions: { arbitrary: 'never-return' } } })
    const result = await request({ rpc })
    expect(result.payload).toEqual({ settings: null, source: 'config' })
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('prefers the latest observed thread settings over an older rollout and strips extra fields', async () => {
    const rpc = vi.fn(async () => { throw new Error('must not load the older rollout') })
    const result = await request({
      rpc,
      getThreadSettings: (threadId) => threadId === 'thread-1' ? {
        approvalPolicy: 'on-request',
        sandboxPolicy: { type: 'readOnly', networkAccess: false, private: 'not-returned' },
        activePermissionProfile: { id: ':read-only', extends: ':workspace', private: 'not-returned' },
        cwd: '/private/project',
      } : null,
    })
    expect(result.payload).toEqual({
      settings: { approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly', networkAccess: false }, activePermissionProfile: { id: ':read-only', extends: ':workspace' } },
      source: 'thread',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('validates the exact route and required thread id without making an RPC', async () => {
    const rpc = vi.fn()
    expect((await request({ rpc }, '/codex-api/not-thread-permissions')).handled).toBe(false)
    expect((await request({ rpc }, '/codex-api/thread-permissions')).statusCode).toBe(400)
    expect((await request({ rpc }, '/codex-api/thread-permissions?threadId=thread-1', 'POST')).statusCode).toBe(405)
    expect(rpc).not.toHaveBeenCalled()
  })
})
