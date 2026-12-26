import { describe, expect, it } from 'vitest'
import type { UiServerRequest } from '../../types/codex'
import {
  approvalContextLabel,
  availableApprovalDecisions,
  buildApprovalReply,
  commandApprovalHint,
} from './approvalPresentation'

function request(method: string, params: unknown = {}, runtimeId?: string): UiServerRequest {
  return {
    id: 7,
    runtimeId,
    method,
    threadId: 'thread-a',
    turnId: 'turn-a',
    itemId: 'item-a',
    receivedAtIso: '2026-12-24T00:00:00.000Z',
    params,
  }
}

describe('approval presentation', () => {
  it('shows a context label for each supported approval family', () => {
    expect(approvalContextLabel('item/commandExecution/requestApproval')).toBe('Terminal')
    expect(approvalContextLabel('execCommandApproval')).toBe('Terminal')
    expect(approvalContextLabel('item/fileChange/requestApproval')).toBe('File changes')
    expect(approvalContextLabel('applyPatchApproval')).toBe('File changes')
    expect(approvalContextLabel('item/permissions/requestApproval')).toBe('Permissions')
    expect(approvalContextLabel('mcpServer/elicitation/request')).toBeNull()
  })

  it('preserves once, session, deny and cancel decisions for command approvals', () => {
    const approval = request('item/commandExecution/requestApproval')
    expect(buildApprovalReply(approval, 'accept')).toEqual({ id: 7, result: { decision: 'accept' } })
    expect(buildApprovalReply(approval, 'acceptForSession')).toEqual({ id: 7, result: { decision: 'acceptForSession' } })
    expect(buildApprovalReply(approval, 'decline')).toEqual({ id: 7, result: { decision: 'decline' } })
    expect(buildApprovalReply(approval, 'cancel')).toEqual({ id: 7, result: { decision: 'cancel' } })
  })

  it('renders and serializes only accept, decline, and cancel for a human command', () => {
    const approval = request('item/commandExecution/requestApproval', {
      kind: 'humanCommand',
      command: 'echo reviewed',
      availableDecisions: ['accept', 'decline', 'cancel'],
    }, 'runtime-a')

    expect(availableApprovalDecisions(approval)).toEqual(['accept', 'decline', 'cancel'])
    expect(commandApprovalHint(approval)).toBe('Requires your approval each time')
    expect(buildApprovalReply(approval, 'accept')).toEqual({
      id: 7, runtimeId: 'runtime-a', result: { decision: 'accept' },
    })
    expect(buildApprovalReply(approval, 'decline')).toEqual({
      id: 7, runtimeId: 'runtime-a', result: { decision: 'decline' },
    })
    expect(buildApprovalReply(approval, 'cancel')).toEqual({
      id: 7, runtimeId: 'runtime-a', result: { decision: 'cancel' },
    })
    expect(() => buildApprovalReply(approval, 'acceptForSession')).toThrow(/did not offer/)
  })

  it('uses the strict human-command offer when an older response omits availableDecisions', () => {
    const approval = request('item/commandExecution/requestApproval', { kind: 'humanCommand' })
    expect(availableApprovalDecisions(approval)).toEqual(['accept', 'decline', 'cancel'])
    const malformed = request('item/commandExecution/requestApproval', {
      kind: 'humanCommand', availableDecisions: ['decline', 'acceptForSession', 'cancel'],
    })
    expect(availableApprovalDecisions(malformed)).toEqual(['decline', 'cancel'])
    expect(() => buildApprovalReply(malformed, 'accept')).toThrow(/did not offer/)
    expect(() => buildApprovalReply(malformed, 'acceptForSession')).toThrow(/did not offer/)
  })

  it('honors restricted ordinary offers and preserves the legacy ordinary approval choices', () => {
    const restricted = request('item/commandExecution/requestApproval', {
      kind: 'command',
      availableDecisions: ['accept', 'cancel'],
    })
    expect(availableApprovalDecisions(restricted)).toEqual(['accept', 'cancel'])
    expect(() => buildApprovalReply(restricted, 'decline')).toThrow(/did not offer/)
    expect(availableApprovalDecisions(request('item/commandExecution/requestApproval'))).toEqual([
      'accept', 'decline', 'acceptForSession',
    ])
    expect(commandApprovalHint(request('item/commandExecution/requestApproval'))).toBeNull()
  })

  it('keeps explicitly offered policy amendments intact without turning them into session approvals', () => {
    const prefix = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['git', 'status'] } }
    const network = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'example.org', action: 'allow' } } } as const
    const offered = [prefix, network]
    const params = { kind: 'command', availableDecisions: ['accept', ...offered, 'cancel'] }
    const approval = request('item/commandExecution/requestApproval', params)
    expect(availableApprovalDecisions(approval)).toEqual(params.availableDecisions)
    for (const decision of offered) {
      expect(buildApprovalReply(approval, decision)).toEqual({ id: 7, result: { decision } })
    }
    const human = request('item/commandExecution/requestApproval', { ...params, kind: 'humanCommand' })
    expect(availableApprovalDecisions(human)).toEqual(['accept', 'cancel'])
    expect(() => buildApprovalReply(human, prefix)).toThrow(/did not offer/)
  })

  it('does not interpret a guardian-review notification as a command approval', () => {
    for (const method of ['item/autoApprovalReview/started', 'item/autoApprovalReview/completed', 'thread/guardianReview']) {
      expect(approvalContextLabel(method)).toBeNull()
      expect(commandApprovalHint(request(method, { kind: 'humanCommand' }))).toBeNull()
    }
  })

  it('maps permissions approval scope to turn or session and preserves denial errors', () => {
    const approval = request('item/permissions/requestApproval', {
      permissions: { fileSystem: { read: ['/workspace'] } },
    })
    expect(buildApprovalReply(approval, 'accept')).toEqual({
      id: 7,
      result: { permissions: { fileSystem: { read: ['/workspace'] } }, scope: 'turn' },
    })
    expect(buildApprovalReply(approval, 'acceptForSession')).toEqual({
      id: 7,
      result: { permissions: { fileSystem: { read: ['/workspace'] } }, scope: 'session' },
    })
    expect(buildApprovalReply(approval, 'decline')).toEqual({
      id: 7,
      error: { code: -32000, message: 'Declined from CodeS.' },
    })
    expect(buildApprovalReply(approval, 'cancel')).toEqual({
      id: 7,
      error: { code: -32000, message: 'Cancelled from CodeS.' },
    })
  })
})
