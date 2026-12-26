import type { UiServerRequest, UiServerRequestReply } from '../../types/codex'

type PolicyAmendment =
  | { acceptWithExecpolicyAmendment: { execpolicy_amendment: string[] } }
  | { applyNetworkPolicyAmendment: { network_policy_amendment: { host: string; action: 'allow' | 'deny' } } }

export type ApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel' | PolicyAmendment
export type ApprovalContextLabel = 'Terminal' | 'File changes' | 'Permissions'

const HUMAN_COMMAND_DECISIONS: ApprovalDecision[] = ['accept', 'decline', 'cancel']
const DEFAULT_DECISIONS: ApprovalDecision[] = ['accept', 'decline', 'acceptForSession']

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export function approvalContextLabel(method: string): ApprovalContextLabel | null {
  if (method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval') return 'Terminal'
  if (method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval') return 'File changes'
  if (method === 'item/permissions/requestApproval') return 'Permissions'
  return null
}

function isHumanCommand(request: UiServerRequest): boolean {
  return request.method === 'item/commandExecution/requestApproval'
    && asRecord(request.params)?.kind === 'humanCommand'
}

function isApprovalDecision(value: unknown): value is ApprovalDecision {
  if (value === 'accept' || value === 'decline' || value === 'cancel' || value === 'acceptForSession') return true
  const row = asRecord(value)
  if (!row || Object.keys(row).length !== 1) return false
  const prefix = asRecord(row.acceptWithExecpolicyAmendment)?.execpolicy_amendment
  if (Array.isArray(prefix)) {
    return prefix.length > 0 && prefix.every((token) => typeof token === 'string' && !/[\r\n]/.test(token))
  }
  const rule = asRecord(asRecord(row.applyNetworkPolicyAmendment)?.network_policy_amendment)
  return typeof rule?.host === 'string' && !!rule.host.trim() && (rule.action === 'allow' || rule.action === 'deny')
}

/** A human checkpoint can never grant session or policy permissions, even with a malformed offer. */
export function availableApprovalDecisions(request: UiServerRequest): ApprovalDecision[] {
  const offered = asRecord(request.params)?.availableDecisions
  const human = isHumanCommand(request)
  if (offered == null) return human ? HUMAN_COMMAND_DECISIONS : DEFAULT_DECISIONS
  if (!Array.isArray(offered)) return []
  return offered.filter(isApprovalDecision).filter((decision) => !human || HUMAN_COMMAND_DECISIONS.includes(decision))
}

export function commandApprovalHint(request: UiServerRequest): string | null {
  return isHumanCommand(request) ? 'Requires your approval each time' : null
}

/** Keep the app-server decision payloads used by both current and legacy approvals. */
export function buildApprovalReply(request: UiServerRequest, decision: ApprovalDecision): UiServerRequestReply {
  if ((isHumanCommand(request) || asRecord(request.params)?.availableDecisions != null || typeof decision === 'object')
      && !availableApprovalDecisions(request).includes(decision)) {
    throw new Error('Codex did not offer this decision for this approval.')
  }
  const runtime = request.runtimeId ? { runtimeId: request.runtimeId } : {}
  if (request.method === 'item/permissions/requestApproval') {
    if (decision === 'decline' || decision === 'cancel') {
      return {
        id: request.id,
        ...runtime,
        error: {
          code: -32000,
          message: decision === 'cancel' ? 'Cancelled from CodeS.' : 'Declined from CodeS.',
        },
      }
    }

    return {
      id: request.id,
      ...runtime,
      result: {
        permissions: asRecord(asRecord(request.params)?.permissions) ?? {},
        scope: decision === 'acceptForSession' ? 'session' : 'turn',
      },
    }
  }

  return { id: request.id, ...runtime, result: { decision } }
}
