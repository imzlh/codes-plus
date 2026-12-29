import { describe, expect, it } from 'vitest'
import {
  mcpNotificationMatchesThread,
  mcpStartupFeedbackKey,
  readMcpServerOauthUpdate,
  readMcpServerStartupUpdate,
  resolveMcpStartupFeedback,
} from './mcpServerNotifications'

describe('MCP server notifications', () => {
  it('parses the app-server startup status payload and ignores the old made-up method', () => {
    expect(readMcpServerStartupUpdate({
      method: 'mcpServer/startupStatus/updated',
      params: {
        threadId: 'thread-1', name: 'filesystem', environmentId: null,
        status: 'failed', durationMs: 120, error: 'process exited', failureReason: 'reauthenticationRequired',
      },
    })).toEqual({
      threadId: 'thread-1', name: 'filesystem', status: 'failed', durationMs: 120,
      error: 'process exited', failureReason: 'reauthenticationRequired',
    })
    expect(readMcpServerStartupUpdate({ method: 'mcpServer/status/updated', params: {} })).toBeNull()
    expect(readMcpServerStartupUpdate({ method: 'mcpServer/startupStatus/updated', params: { name: 'x', status: 'warming' } })).toBeNull()
  })

  it('parses OAuth completion success and failure without losing the server scope', () => {
    expect(readMcpServerOauthUpdate({
      method: 'mcpServer/oauthLogin/completed',
      params: { name: 'github', threadId: null, success: false, error: 'consent denied' },
    })).toEqual({ threadId: null, name: 'github', success: false, error: 'consent denied' })
    expect(readMcpServerOauthUpdate({
      method: 'mcpServer/oauthLogin/completed',
      params: { name: 'github', success: true },
    })).toEqual({ threadId: null, name: 'github', success: true, error: null })
  })

  it('accepts global events and only accepts thread-scoped events for the active thread', () => {
    expect(mcpNotificationMatchesThread(null, '')).toBe(true)
    expect(mcpNotificationMatchesThread('thread-1', 'thread-1')).toBe(true)
    expect(mcpNotificationMatchesThread('thread-2', 'thread-1')).toBe(false)
    expect(mcpNotificationMatchesThread('thread-1', '')).toBe(false)
  })

  it('prefers the active thread status over the global server status', () => {
    const feedback = {
      [mcpStartupFeedbackKey(null, 'github')]: { threadId: null, name: 'github', status: 'ready', durationMs: null, error: null, failureReason: null },
      [mcpStartupFeedbackKey('thread-1', 'github')]: { threadId: 'thread-1', name: 'github', status: 'failed', durationMs: null, error: 'failed here', failureReason: null },
    } as const
    expect(resolveMcpStartupFeedback(feedback, 'github', 'thread-1')?.status).toBe('failed')
    expect(resolveMcpStartupFeedback(feedback, 'github', 'thread-2')?.status).toBe('ready')
  })
})
