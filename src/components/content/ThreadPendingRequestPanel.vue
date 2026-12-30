<template>
  <section v-if="request" class="thread-pending-request">
    <article
      :key="[request.runtimeId, request.id].join(':')"
      class="thread-pending-request-shell"
      :class="{ 'thread-pending-request-shell--no-top-radius': hasQueueAbove }"
    >
      <template v-if="isApprovalRequest(request)">
        <header class="thread-pending-request-approval-context">
          <component :is="approvalContextIcon(request)" class="thread-pending-request-approval-icon" aria-hidden="true" />
          <span>{{ t(approvalContextLabel(request.method) ?? 'Awaiting approval') }}</span>
        </header>
        <p class="thread-pending-request-title">{{ requestPanelPrompt(request) }}</p>
        <p v-if="approvalHint" class="thread-pending-request-approval-hint" role="note">
          {{ t(approvalHint) }}
        </p>
        <pre
          v-if="requestPreview(request)"
          class="thread-pending-request-command-line"
          :data-tooltip="requestPreview(request)"
        ><code>{{ requestPreview(request) }}</code></pre>

        <section v-if="approvalDecisions.length" class="thread-pending-request-approval-actions">
          <button
            v-if="approvalDecisions.includes('decline')"
            type="button"
            class="thread-pending-request-deny"
            @click="onRespondApproval(request, 'decline')"
          >
            {{ t('Deny') }}
          </button>
          <button
            v-if="approvalDecisions.includes('cancel')"
            type="button"
            class="thread-pending-request-deny thread-pending-request-cancel"
            @click="onRespondApproval(request, 'cancel')"
          >
            {{ t('Cancel turn') }}
          </button>
          <div v-if="primaryDecision" class="thread-pending-request-allow-split">
            <button
              type="button"
              class="thread-pending-request-allow"
              @click="onRespondApproval(request, primaryDecision)"
            >
              {{ approvalOptionLabel(request, primaryDecision) }}
            </button>
            <details v-if="moreDecisions.length" class="thread-pending-request-allow-menu">
              <summary :aria-label="t('More approval options')" :data-tooltip="t('More approval options')">
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m5 7.5 5 5 5-5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>
              </summary>
              <div class="thread-pending-request-allow-menu-items" role="menu">
                <button
                  v-for="(decision, index) in moreDecisions"
                  :key="index"
                  type="button"
                  role="menuitem"
                  @click="onRespondApproval(request, decision)"
                >
                  {{ approvalOptionLabel(request, decision) }}
                </button>
              </div>
            </details>
          </div>
        </section>
        <p v-else class="thread-pending-request-approval-hint" role="status">{{ t('No supported approval options are available.') }}</p>
      </template>

      <template v-else>
        <header class="thread-pending-request-header">
          <div class="thread-pending-request-heading">
            <p class="thread-pending-request-eyebrow">{{ requestPanelTitle(request) }}</p>
            <p class="thread-pending-request-title">{{ requestPanelPrompt(request) }}</p>
          </div>
          <span v-if="(requestCount ?? 0) > 1" class="thread-pending-request-counter">{{ requestCount ?? 0 }} pending</span>
        </header>

        <div v-if="requestPreview(request)" class="thread-pending-request-preview">
          <code class="thread-pending-request-preview-code">{{ requestPreview(request) }}</code>
        </div>

        <section v-if="request.method === 'mcpServer/elicitation/request'" class="thread-pending-request-user-input">
          <p v-if="readMcpElicitationServerName(request)" class="thread-pending-request-question-description">
            {{ t('Server') }}: {{ readMcpElicitationServerName(request) }}
          </p>

          <a
            v-if="readMcpElicitationUrl(request)"
            class="thread-pending-request-link"
            :href="readMcpElicitationUrl(request)"
            target="_blank"
            rel="noopener noreferrer"
          >
            {{ t('Open authorization link') }}
          </a>

          <div
            v-for="field in readMcpElicitationFields(request)"
            :key="`${request.id}:${field.key}`"
            class="thread-pending-request-question"
          >
            <p class="thread-pending-request-question-title">
              {{ field.label }}<span v-if="field.required"> *</span>
            </p>
            <p v-if="field.description" class="thread-pending-request-question-text">{{ field.description }}</p>

            <label v-if="field.kind === 'string' || field.kind === 'number'" class="thread-pending-request-input-wrap">
              <span class="thread-pending-request-select-label">{{ t('Value') }}</span>
              <input
                class="thread-pending-request-input"
                :type="field.inputType"
                :value="String(readMcpElicitationFieldValue(request.id, field) ?? '')"
                @input="onMcpElicitationFieldInput(request.id, field, $event)"
              />
            </label>

            <label v-else-if="field.kind === 'boolean'" class="thread-pending-request-select-wrap">
              <span class="thread-pending-request-select-label">{{ t('Choice') }}</span>
              <select
                class="thread-pending-request-select"
                :value="serializeMcpBooleanValue(readMcpElicitationFieldValue(request.id, field))"
                @change="onMcpElicitationBooleanChange(request.id, field, $event)"
              >
                <option v-if="!field.hasExplicitDefault" value="">{{ t('Select true or false') }}</option>
                <option value="true">{{ t('True') }}</option>
                <option value="false">{{ t('False') }}</option>
              </select>
            </label>

            <label v-else-if="field.kind === 'singleEnum'" class="thread-pending-request-select-wrap">
              <span class="thread-pending-request-select-label">{{ t('Choice') }}</span>
              <select
                class="thread-pending-request-select"
                :value="String(readMcpElicitationFieldValue(request.id, field) ?? '')"
                @change="onMcpElicitationFieldInput(request.id, field, $event)"
              >
                <option v-if="!field.hasExplicitDefault" value="">{{ t('Select an option') }}</option>
                <option
                  v-for="option in field.options"
                  :key="`${request.id}:${field.key}:${option.value}`"
                  :value="option.value"
                >
                  {{ option.label }}
                </option>
              </select>
            </label>

            <div v-else class="thread-pending-request-question-options">
              <label
                v-for="option in field.options"
                :key="`${request.id}:${field.key}:${option.value}`"
                class="thread-pending-request-checkbox-row"
              >
                <input
                  class="thread-pending-request-checkbox"
                  type="checkbox"
                  :checked="readMcpElicitationMultiValue(request.id, field).includes(option.value)"
                  @change="onMcpElicitationMultiToggle(request.id, field, option.value, $event)"
                />
                <span class="thread-pending-request-checkbox-label">{{ option.label }}</span>
              </label>
            </div>
          </div>

          <p v-if="mcpElicitationValidationError" class="thread-pending-request-validation-error">
            {{ mcpElicitationValidationError }}
          </p>

          <footer class="thread-pending-request-footer">
            <button type="button" class="thread-pending-request-secondary" @click="onRespondMcpElicitation(request, 'cancel')">
              {{ t('Cancel') }}
            </button>
            <button type="button" class="thread-pending-request-secondary" @click="onRespondMcpElicitation(request, 'decline')">
              {{ t('Decline') }}
            </button>
            <button type="button" class="thread-pending-request-primary" @click="onRespondMcpElicitation(request, 'accept')">
              {{ t('Continue') }}
            </button>
          </footer>
        </section>

        <section v-else-if="request.method === 'item/tool/requestUserInput'" class="thread-pending-request-user-input">
          <div
            v-for="question in readToolQuestions(request)"
            :key="`${request.id}:${question.id}`"
            class="thread-pending-request-question"
          >
            <p class="thread-pending-request-question-title">{{ question.header || question.question }}</p>
            <p v-if="question.question" class="thread-pending-request-question-text">{{ question.question }}</p>

            <div v-if="question.options.length > 0" class="thread-pending-request-question-options">
              <label class="thread-pending-request-select-wrap">
                <span class="thread-pending-request-select-label">{{ t('Choice') }}</span>
                <select
                  class="thread-pending-request-select"
                  :value="readQuestionAnswer(request.id, question.id, question.options[0]?.label || '')"
                  @change="onQuestionAnswerChange(request.id, question.id, $event)"
                >
                  <option
                    v-for="option in question.options"
                    :key="`${request.id}:${question.id}:${option.label}`"
                    :value="option.label"
                  >
                    {{ option.label }}
                  </option>
                </select>
              </label>

              <p
                v-if="selectedOptionDescription(request.id, question.id, question.options)"
                class="thread-pending-request-question-description"
              >
                {{ selectedOptionDescription(request.id, question.id, question.options) }}
              </p>
            </div>

            <label v-if="question.isOther" class="thread-pending-request-input-wrap">
              <span class="thread-pending-request-select-label">{{ t('Other answer') }}</span>
              <input
                class="thread-pending-request-input"
                type="text"
                :value="readQuestionOtherAnswer(request.id, question.id)"
                :placeholder="t('Other answer')"
                @input="onQuestionOtherAnswerInput(request.id, question.id, $event)"
              />
            </label>
          </div>

          <footer class="thread-pending-request-footer">
            <button type="button" class="thread-pending-request-primary" @click="onRespondToolRequestUserInput(request)">
              {{ t('Send') }}
            </button>
          </footer>
        </section>

        <section v-else-if="request.method === 'item/tool/call'" class="thread-pending-request-actions">
          <button type="button" class="thread-pending-request-primary" @click="onRespondToolCallFailure(request)">
            {{ t('Fail Tool Call') }}
          </button>
          <button type="button" class="thread-pending-request-secondary" @click="onRespondToolCallSuccess(request)">
            {{ t('Success (Empty)') }}
          </button>
        </section>

        <section v-else class="thread-pending-request-actions">
          <button type="button" class="thread-pending-request-primary" @click="onRespondEmptyResult(request)">
            {{ t('Return Empty Result') }}
          </button>
          <button type="button" class="thread-pending-request-secondary" @click="onRejectUnknownRequest(request)">
            {{ t('Reject Request') }}
          </button>
        </section>
      </template>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { UiServerRequest, UiServerRequestReply } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import {
  IconCodexFolder,
  IconCodexShieldExclamation,
  IconCodexTerminal,
} from '../icons/codex'
import {
  approvalContextLabel,
  availableApprovalDecisions,
  buildApprovalReply,
  commandApprovalHint,
  type ApprovalDecision,
} from './approvalPresentation'

type ParsedToolQuestion = {
  id: string
  header: string
  question: string
  isOther: boolean
  options: Array<{ label: string; description: string }>
}

type McpElicitationFieldOption = {
  value: string
  label: string
}

type McpElicitationField = {
  key: string
  label: string
  description: string
  required: boolean
  kind: 'string' | 'number' | 'boolean' | 'singleEnum' | 'multiEnum'
  inputType: string
  options: McpElicitationFieldOption[]
  defaultValue: string | number | boolean | string[] | null
  hasExplicitDefault: boolean
}

const props = defineProps<{
  request: UiServerRequest | null
  requestCount?: number
  hasQueueAbove?: boolean
}>()

const emit = defineEmits<{
  respondServerRequest: [payload: UiServerRequestReply]
}>()

const toolQuestionAnswers = ref<Record<string, string>>({})
const toolQuestionOtherAnswers = ref<Record<string, string>>({})
const mcpElicitationAnswers = ref<Record<string, string | number | boolean | string[] | null>>({})
const mcpElicitationValidationError = ref('')
const { t } = useUiLanguage()
const approvalHint = computed(() => props.request ? commandApprovalHint(props.request) : null)
const approvalDecisions = computed(() => props.request ? availableApprovalDecisions(props.request) : [])
const primaryDecision = computed(() => approvalDecisions.value.includes('accept')
  ? 'accept'
  : approvalDecisions.value.find((decision) => decision !== 'decline' && decision !== 'cancel'))
const moreDecisions = computed(() => approvalDecisions.value.filter((decision) => (
  decision !== 'decline' && decision !== 'cancel' && decision !== primaryDecision.value
)))

const approvalContextIcons = {
  Terminal: IconCodexTerminal,
  'File changes': IconCodexFolder,
  Permissions: IconCodexShieldExclamation,
}

function approvalContextIcon(request: UiServerRequest): typeof IconCodexTerminal {
  const label = approvalContextLabel(request.method) ?? 'Terminal'
  return approvalContextIcons[label]
}

function approvalOptionLabel(request: UiServerRequest, decision: ApprovalDecision): string {
  if (decision === 'accept') return t('Allow once')
  if (typeof decision === 'object') {
    if ('acceptWithExecpolicyAmendment' in decision) {
      const prefix = decision.acceptWithExecpolicyAmendment.execpolicy_amendment.map(formatCommandToken).join(' ')
      return t('Always allow commands starting with {prefix}', { prefix })
    }
    const { action, host } = decision.applyNetworkPolicyAmendment.network_policy_amendment
    return t(action === 'allow' ? 'Always allow {host}' : 'Always block {host}', { host })
  }
  const params = asRecord(request.params)
  return t(params?.conversationId || params?.conversation_id ? 'Allow for conversation' : 'Allow for session')
}

function respond(request: UiServerRequest, reply: UiServerRequestReply): void {
  emit('respondServerRequest', { ...reply, runtimeId: request.runtimeId ?? reply.runtimeId })
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function formatCommandToken(value: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : JSON.stringify(value)
}

function readCommandPreview(params: Record<string, unknown>): string {
  // An action can describe only part of a compound command. Show the full text verbatim.
  if (typeof params.command === 'string' && params.command.trim()) return params.command
  if (Array.isArray(params.command)) {
    const parts = params.command.filter((part): part is string => typeof part === 'string')
    if (parts.length > 0) {
      return parts.map((part) => formatCommandToken(part)).join(' ')
    }
  }

  const actions = Array.isArray(params.commandActions) ? params.commandActions : []
  return actions.map((action) => readString(asRecord(action)?.command)).filter(Boolean).join('\n')
}

function isCommandApprovalRequest(request: UiServerRequest): boolean {
  return request.method === 'item/commandExecution/requestApproval' || request.method === 'execCommandApproval'
}

function isFileApprovalRequest(request: UiServerRequest): boolean {
  return request.method === 'item/fileChange/requestApproval' || request.method === 'applyPatchApproval'
}

function isPermissionsApprovalRequest(request: UiServerRequest): boolean {
  return request.method === 'item/permissions/requestApproval'
}

function isApprovalRequest(request: UiServerRequest): boolean {
  return isCommandApprovalRequest(request) || isFileApprovalRequest(request) || isPermissionsApprovalRequest(request)
}

function isMcpElicitationRequest(request: UiServerRequest): boolean {
  return request.method === 'mcpServer/elicitation/request'
}

function readRequestReason(request: UiServerRequest): string {
  const params = asRecord(request.params)
  return readString(params?.reason) || readString(params?.prompt) || readString(params?.message)
}

function requestPanelTitle(request: UiServerRequest): string {
  if (isApprovalRequest(request)) return 'Awaiting approval'
  if (isMcpElicitationRequest(request)) return 'MCP server input required'
  if (request.method === 'item/tool/requestUserInput') return 'Awaiting response'
  if (request.method === 'item/tool/call') return 'Tool call waiting for response'
  return request.method
}

function requestPanelPrompt(request: UiServerRequest): string {
  const explicit = readRequestReason(request)
  if (explicit) return explicit
  if (isCommandApprovalRequest(request)) {
    const params = asRecord(request.params)
    if (params?.kind === 'writeStdin') return t('Send input to the existing terminal?')
    const host = readString(asRecord(params?.networkApprovalContext)?.host)
    return host ? t('Allow network access to {host}?', { host }) : t('Do you want to run this command?')
  }
  if (isFileApprovalRequest(request)) return t('Do you want to make these changes?')
  if (isPermissionsApprovalRequest(request)) return t('Do you want to grant these permissions?')
  if (isMcpElicitationRequest(request)) return 'An MCP server needs your input before Codex can continue.'
  if (request.method === 'item/tool/requestUserInput') return 'Codex needs your answer before it can continue.'
  return 'Codex is waiting for a response before it can continue.'
}

function requestPreview(request: UiServerRequest): string {
  const params = asRecord(request.params)
  if (!params) return ''

  if (isCommandApprovalRequest(request)) {
    return readCommandPreview(params)
  }

  if (isFileApprovalRequest(request)) {
    const grantRoot = readString(params.grantRoot) || readString(params.grant_root)
    if (grantRoot) return grantRoot.replace(/\s+/g, ' ').trim()

    const fileChanges = asRecord(params.fileChanges) ?? asRecord(params.changes)
    if (!fileChanges) return ''

    const paths = Object.keys(fileChanges).map((path) => path.trim()).filter((path) => path.length > 0)
    if (paths.length === 0) return ''
    return paths.slice(0, 3).join(', ')
  }

  if (isPermissionsApprovalRequest(request)) {
    return formatPermissionsPreview(params.permissions)
  }

  if (isMcpElicitationRequest(request)) {
    return readString(params.serverName) || readString(params.url)
  }

  return ''
}

function formatPermissionsPreview(value: unknown): string {
  const permissions = asRecord(value)
  if (!permissions) return ''
  const parts: string[] = []
  const fileSystem = asRecord(permissions.fileSystem)
  const network = asRecord(permissions.network)

  const readPaths = Array.isArray(fileSystem?.read) ? fileSystem.read.filter((entry): entry is string => typeof entry === 'string') : []
  const writePaths = Array.isArray(fileSystem?.write) ? fileSystem.write.filter((entry): entry is string => typeof entry === 'string') : []
  if (readPaths.length > 0) parts.push(`Read: ${readPaths.join(', ')}`)
  if (writePaths.length > 0) parts.push(`Write: ${writePaths.join(', ')}`)
  if (network?.enabled === true) parts.push('Network access')

  return parts.join(' • ')
}

watch(
  [() => props.request?.id, () => props.request?.runtimeId],
  () => {
    toolQuestionAnswers.value = {}
    toolQuestionOtherAnswers.value = {}
    mcpElicitationAnswers.value = {}
    mcpElicitationValidationError.value = ''
  },
  { immediate: true },
)

function toolQuestionKey(requestId: number, questionId: string): string {
  return `${String(requestId)}:${questionId}`
}

function readToolQuestions(request: UiServerRequest): ParsedToolQuestion[] {
  const params = asRecord(request.params)
  const questions = Array.isArray(params?.questions) ? params.questions : []
  const parsed: ParsedToolQuestion[] = []

  for (const row of questions) {
    const question = asRecord(row)
    if (!question) continue

    const id = readString(question.id)
    if (!id) continue

    const options = Array.isArray(question.options)
      ? question.options
        .map((option) => asRecord(option))
        .map((option) => ({
          label: readString(option?.label),
          description: readString(option?.description),
        }))
        .filter((option) => option.label.length > 0)
      : []

    parsed.push({
      id,
      header: readString(question.header),
      question: readString(question.question),
      isOther: question.isOther === true,
      options,
    })
  }

  return parsed
}

function readQuestionAnswer(requestId: number, questionId: string, fallback: string): string {
  const key = toolQuestionKey(requestId, questionId)
  const saved = toolQuestionAnswers.value[key]
  if (typeof saved === 'string' && saved.length > 0) return saved
  return fallback
}

function readQuestionOtherAnswer(requestId: number, questionId: string): string {
  return toolQuestionOtherAnswers.value[toolQuestionKey(requestId, questionId)] ?? ''
}

function onQuestionAnswerChange(requestId: number, questionId: string, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLSelectElement)) return
  const key = toolQuestionKey(requestId, questionId)
  toolQuestionAnswers.value = {
    ...toolQuestionAnswers.value,
    [key]: target.value,
  }
}

function onQuestionOtherAnswerInput(requestId: number, questionId: string, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const key = toolQuestionKey(requestId, questionId)
  toolQuestionOtherAnswers.value = {
    ...toolQuestionOtherAnswers.value,
    [key]: target.value,
  }
}

function selectedOptionDescription(
  requestId: number,
  questionId: string,
  options: Array<{ label: string; description: string }>,
): string {
  const selected = readQuestionAnswer(requestId, questionId, options[0]?.label || '')
  return options.find((option) => option.label === selected)?.description ?? ''
}

function mcpElicitationAnswerKey(requestId: number, fieldKey: string): string {
  return `${String(requestId)}:${fieldKey}`
}

function readMcpElicitationServerName(request: UiServerRequest): string {
  return readString(asRecord(request.params)?.serverName)
}

function readMcpElicitationUrl(request: UiServerRequest): string {
  const rawUrl = readString(asRecord(request.params)?.url)
  if (!rawUrl) return ''

  try {
    const parsed = new URL(rawUrl)
    const protocol = parsed.protocol.toLowerCase()
    return protocol === 'https:' || protocol === 'http:' ? parsed.toString() : ''
  } catch {
    return ''
  }
}

function readMcpElicitationFields(request: UiServerRequest): McpElicitationField[] {
  const params = asRecord(request.params)
  const requestedSchema = asRecord(params?.requestedSchema)
  const properties = asRecord(requestedSchema?.properties)
  if (!properties) return []

  const required = new Set(
    Array.isArray(requestedSchema?.required)
      ? requestedSchema.required.filter((entry): entry is string => typeof entry === 'string')
      : [],
  )

  return Object.entries(properties)
    .map(([key, value]) => parseMcpElicitationField(key, asRecord(value), required.has(key)))
    .filter((field): field is McpElicitationField => field !== null)
}

function parseMcpElicitationField(
  key: string,
  schema: Record<string, unknown> | null,
  required: boolean,
): McpElicitationField | null {
  if (!schema) return null

  const label = readString(schema.title) || key
  const description = readString(schema.description)
  const type = readString(schema.type)

  if (type === 'boolean') {
    return {
      key,
      label,
      description,
      required,
      kind: 'boolean',
      inputType: 'checkbox',
      options: [],
      defaultValue: typeof schema.default === 'boolean' ? schema.default : null,
      hasExplicitDefault: typeof schema.default === 'boolean',
    }
  }

  if (type === 'number' || type === 'integer') {
    return {
      key,
      label,
      description,
      required,
      kind: 'number',
      inputType: 'number',
      options: [],
      defaultValue: typeof schema.default === 'number' ? schema.default : null,
      hasExplicitDefault: typeof schema.default === 'number',
    }
  }

  const options = readMcpElicitationOptions(schema)
  if (type === 'array') {
    return {
      key,
      label,
      description,
      required,
      kind: 'multiEnum',
      inputType: 'checkbox',
      options,
      defaultValue: Array.isArray(schema.default)
        ? schema.default.filter((entry): entry is string => typeof entry === 'string')
        : [],
      hasExplicitDefault: Array.isArray(schema.default),
    }
  }

  const stringDefault = readOptionalString(schema.default)
  if (options.length > 0) {
    return {
      key,
      label,
      description,
      required,
      kind: 'singleEnum',
      inputType: 'select',
      options,
      defaultValue: stringDefault,
      hasExplicitDefault: stringDefault !== null,
    }
  }

  return {
    key,
    label,
    description,
    required,
    kind: 'string',
    inputType: readMcpElicitationInputType(schema),
    options: [],
    defaultValue: stringDefault,
    hasExplicitDefault: stringDefault !== null,
  }
}

function readMcpElicitationOptions(schema: Record<string, unknown>): McpElicitationFieldOption[] {
  const titled = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : []
  const titledOptions = titled
    .map((option) => asRecord(option))
    .map((option) => ({
      value: readString(option?.const),
      label: readString(option?.title) || readString(option?.const),
    }))
    .filter((option) => option.value.length > 0)
  if (titledOptions.length > 0) return titledOptions

  const items = asRecord(schema.items)
  if (items) {
    const nested = readMcpElicitationOptions(items)
    if (nested.length > 0) return nested
  }

  const values = Array.isArray(schema.enum) ? schema.enum.filter((entry): entry is string => typeof entry === 'string') : []
  const names = Array.isArray(schema.enumNames) ? schema.enumNames.filter((entry): entry is string => typeof entry === 'string') : []
  return values.map((value, index) => ({ value, label: names[index] || value }))
}

function readMcpElicitationInputType(schema: Record<string, unknown>): string {
  const format = readString(schema.format)
  if (format === 'email') return 'email'
  if (format === 'uri') return 'url'
  if (format === 'date') return 'date'
  if (format === 'date-time') return 'datetime-local'
  return 'text'
}

function readMcpElicitationFieldValue(requestId: number, field: McpElicitationField): string | number | boolean | string[] | null {
  const saved = mcpElicitationAnswers.value[mcpElicitationAnswerKey(requestId, field.key)]
  if (saved !== undefined) return saved
  return field.defaultValue
}

function readMcpElicitationMultiValue(requestId: number, field: McpElicitationField): string[] {
  const value = readMcpElicitationFieldValue(requestId, field)
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

function onMcpElicitationFieldInput(requestId: number, field: McpElicitationField, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLSelectElement)) return

  const rawValue = target.value
  const nextValue =
    field.kind === 'number'
      ? rawValue
      : rawValue

  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: rawValue.length > 0 ? nextValue : null,
  }
  mcpElicitationValidationError.value = ''
}

function onMcpElicitationBooleanChange(requestId: number, field: McpElicitationField, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLSelectElement)) return

  let nextValue: boolean | null = null
  if (target.value === 'true') nextValue = true
  else if (target.value === 'false') nextValue = false

  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: nextValue,
  }
  mcpElicitationValidationError.value = ''
}

function onMcpElicitationMultiToggle(
  requestId: number,
  field: McpElicitationField,
  optionValue: string,
  event: Event,
): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const current = new Set(readMcpElicitationMultiValue(requestId, field))
  if (target.checked) current.add(optionValue)
  else current.delete(optionValue)
  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: Array.from(current),
  }
  mcpElicitationValidationError.value = ''
}

function serializeMcpBooleanValue(value: string | number | boolean | string[] | null): string {
  if (value === true) return 'true'
  if (value === false) return 'false'
  return ''
}

function isMcpElicitationFieldAnswered(requestId: number, field: McpElicitationField): boolean {
  const value = readMcpElicitationFieldValue(requestId, field)
  if (field.kind === 'multiEnum') {
    return Array.isArray(value) && value.length > 0
  }
  if (field.kind === 'boolean') {
    return typeof value === 'boolean'
  }
  if (field.kind === 'number') {
    if (typeof value === 'number') return true
    return typeof value === 'string' && value.trim().length > 0
  }
  return typeof value === 'string' && value.trim().length > 0
}

function validateMcpElicitationRequest(request: UiServerRequest): string {
  const missingLabels = readMcpElicitationFields(request)
    .filter((field) => field.required && !isMcpElicitationFieldAnswered(request.id, field))
    .map((field) => field.label)

  if (missingLabels.length === 0) return ''
  if (missingLabels.length === 1) return `Answer the required field: ${missingLabels[0]}.`
  return `Answer the required fields: ${missingLabels.join(', ')}.`
}

function buildMcpElicitationContent(request: UiServerRequest): Record<string, unknown> {
  const content: Record<string, unknown> = {}
  for (const field of readMcpElicitationFields(request)) {
    const value = readMcpElicitationFieldValue(request.id, field)
    if (field.kind === 'multiEnum') {
      const arrayValue = Array.isArray(value) ? value : []
      if (arrayValue.length > 0 || field.required) content[field.key] = arrayValue
      continue
    }
    if (field.kind === 'boolean') {
      if (typeof value === 'boolean') content[field.key] = value
      continue
    }
    if (field.kind === 'number') {
      const numberValue = typeof value === 'number' ? value : Number(String(value).trim())
      if (!Number.isNaN(numberValue)) content[field.key] = numberValue
      continue
    }
    const textValue = String(value ?? '').trim()
    if (textValue.length > 0 || field.required) content[field.key] = textValue
  }
  return content
}

function onRespondApproval(request: UiServerRequest, decision: ApprovalDecision): void {
  if (!approvalDecisions.value.includes(decision)) return
  respond(request, buildApprovalReply(request, decision))
}

function onRespondMcpElicitation(request: UiServerRequest, action: 'accept' | 'decline' | 'cancel'): void {
  const params = asRecord(request.params)
  const result: Record<string, unknown> = { action }

  if (action === 'accept' && readString(params?.mode) === 'form') {
    const validationError = validateMcpElicitationRequest(request)
    if (validationError) {
      mcpElicitationValidationError.value = validationError
      return
    }
    result.content = buildMcpElicitationContent(request)
  }

  respond(request, {
    id: request.id,
    result,
  })
}

function onRespondToolRequestUserInput(request: UiServerRequest): void {
  const questions = readToolQuestions(request)
  const answers: Record<string, { answers: string[] }> = {}

  for (const question of questions) {
    const selected = readQuestionAnswer(request.id, question.id, question.options[0]?.label || '')
    const other = readQuestionOtherAnswer(request.id, question.id).trim()
    const values = [selected, other].map((value) => value.trim()).filter((value) => value.length > 0)
    answers[question.id] = { answers: values }
  }

  respond(request, {
    id: request.id,
    result: { answers },
  })
}

function onRespondToolCallFailure(request: UiServerRequest): void {
  respond(request, {
    id: request.id,
    result: {
      success: false,
      contentItems: [
        {
          type: 'inputText',
          text: 'Tool call rejected from CodeS.',
        },
      ],
    },
  })
}

function onRespondToolCallSuccess(request: UiServerRequest): void {
  respond(request, {
    id: request.id,
    result: {
      success: true,
      contentItems: [],
    },
  })
}

function onRespondEmptyResult(request: UiServerRequest): void {
  respond(request, {
    id: request.id,
    result: {},
  })
}

function onRejectUnknownRequest(request: UiServerRequest): void {
  respond(request, {
    id: request.id,
    error: {
      code: -32000,
      message: 'Rejected from CodeS.',
    },
  })
}
</script>

<style scoped>
@reference "tailwindcss";

.thread-pending-request {
  @apply mx-auto w-full max-w-[min(var(--chat-column-max,45rem),100%)];
}

.thread-pending-request-shell {
  @apply w-full border px-4 py-4;
  --pending-request-primary: #006dcc;
  --pending-request-primary-hover: #005fb8;
  border-radius: var(--codex-radius-3xl);
  border-color: var(--codex-border);
  background: var(--codex-panel-surface);
  color: var(--codex-text);
}

.thread-pending-request-shell--no-top-radius {
  @apply rounded-t-none border-t-0;
}

.thread-pending-request-header {
  @apply flex items-start justify-between gap-3;
}

.thread-pending-request-heading {
  @apply flex min-w-0 flex-1 flex-col gap-1;
}

.thread-pending-request-eyebrow {
  @apply m-0 text-xs leading-5;
  color: var(--codex-muted-text);
}

.thread-pending-request-title {
  @apply m-0 whitespace-pre-wrap break-words font-medium leading-5;
  font-size: var(--codex-ui-font-size);
}

.thread-pending-request-approval-context {
  @apply mb-2 inline-flex items-center gap-2 text-xs leading-5;
  color: var(--codex-muted-text);
}

.thread-pending-request-approval-icon {
  @apply size-4 shrink-0;
}

.thread-pending-request-approval-actions {
  @apply mt-4 flex flex-wrap gap-2;
}

.thread-pending-request-deny,
.thread-pending-request-allow,
.thread-pending-request-allow-menu > summary {
  @apply flex min-h-10 cursor-pointer items-center justify-center rounded-full border text-sm font-medium transition-colors;
}

.thread-pending-request-deny {
  @apply min-w-24 flex-1 bg-transparent px-3;
  border-color: var(--codex-border-heavy);
  color: var(--codex-text);
}

.thread-pending-request-deny:hover,
.thread-pending-request-secondary:hover,
.thread-pending-request-link:hover {
  background: var(--codex-control-hover);
}

.thread-pending-request-approval-hint {
  @apply mb-0 mt-2 text-xs leading-5;
  color: var(--codex-muted-text);
}

.thread-pending-request-allow-split {
  @apply relative flex min-w-28 flex-1 overflow-visible rounded-full;
  background: var(--pending-request-primary);
  color: white;
}

.thread-pending-request-allow {
  @apply min-w-0 flex-1 bg-transparent px-3 text-white;
  border-color: transparent;
}

.thread-pending-request-allow:hover,
.thread-pending-request-allow-menu > summary:hover {
  background: var(--pending-request-primary-hover);
}

.thread-pending-request-allow:not(:only-child) {
  @apply rounded-e-none;
}

.thread-pending-request-allow-menu {
  @apply relative shrink-0;
}

.thread-pending-request-allow-menu > summary {
  @apply w-10 list-none rounded-s-none rounded-e-full border-s-0 bg-transparent px-3 text-white;
  border-color: rgb(255 255 255 / 24%);
}

.thread-pending-request-allow-menu > summary::-webkit-details-marker {
  display: none;
}

.thread-pending-request-allow-menu > summary svg {
  @apply size-4;
}

.thread-pending-request-allow-menu[open] > summary svg {
  transform: rotate(180deg);
}

@media (prefers-reduced-motion: no-preference) {
  /* The shell is keyed by request. Dismiss it immediately on resolution so
     there is never a stale action over the newly restored composer. */
  .thread-pending-request-shell {
    animation: request-arrive 160ms cubic-bezier(.2, .75, .25, 1);
  }

  .thread-pending-request-shell--no-top-radius {
    --request-offset: 0px;
  }

  .thread-pending-request-allow-menu > summary svg {
    transition: transform 130ms ease-out;
  }

  .thread-pending-request-allow-menu[open] .thread-pending-request-allow-menu-items {
    animation: request-arrive 120ms ease-out;
  }
}

@keyframes request-arrive {
  from { opacity: .55; transform: translateY(var(--request-offset, 4px)); }
}

.thread-pending-request-allow-menu-items {
  @apply absolute end-0 bottom-[calc(100%+0.5rem)] z-20 min-w-44 w-max max-w-[min(22rem,75vw)] rounded-xl border p-1 shadow-lg;
  border-color: var(--codex-border);
  background: var(--codex-popover-surface);
  color: var(--codex-text);
}

.thread-pending-request-allow-menu-items button {
  @apply w-full cursor-pointer rounded-lg px-3 py-2 text-start text-sm break-words;
}

.thread-pending-request-allow-menu-items button:hover {
  background: var(--codex-control-hover);
}

.thread-pending-request-counter {
  @apply shrink-0 rounded-full px-2 py-0.5 text-xs;
  background: var(--codex-subtle-surface);
  color: var(--codex-muted-text);
}

.thread-pending-request-command-line,
.thread-pending-request-preview {
  @apply mt-3 rounded-lg px-3 py-2 text-sm;
  background: var(--codex-subtle-surface);
  color: var(--codex-text);
}

.thread-pending-request-command-line {
  @apply max-h-32 overflow-auto whitespace-pre-wrap break-words font-mono leading-relaxed;
  font-size: var(--codex-code-font-size);
}

.thread-pending-request-command-line code {
  font-family: inherit;
}

.thread-pending-request-preview-code {
  @apply block truncate whitespace-nowrap font-mono;
}

.thread-pending-request-approval,
.thread-pending-request-user-input {
  @apply mt-3 flex flex-col gap-3;
}

.thread-pending-request-options {
  @apply flex flex-col gap-1.5;
}

.thread-pending-request-option {
  @apply flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-xl px-2 py-1.5 text-start transition-colors;
}

.thread-pending-request-option:hover,
.thread-pending-request-option.is-selected {
  background: var(--codex-control-hover);
}

.thread-pending-request-option-index {
  @apply shrink-0 text-xs font-medium leading-none;
  color: var(--codex-muted-text);
}

.thread-pending-request-option-label {
  @apply min-w-0 text-sm leading-5 break-words;
}

.thread-pending-request-inline-input {
  @apply flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border px-3 text-sm transition-colors;
  border-color: var(--codex-border-heavy);
  background: var(--codex-bg);
  color: var(--codex-muted-text);
}

.thread-pending-request-inline-input.is-active {
  color: var(--codex-text);
}

.thread-pending-request-inline-control {
  @apply w-full min-w-0 border-none bg-transparent p-0 text-sm leading-5 outline-none;
  color: var(--codex-text);
}

.thread-pending-request-question {
  @apply min-w-0 py-1;
}

.thread-pending-request-question + .thread-pending-request-question {
  @apply border-t pt-3;
  border-color: var(--codex-border);
}

.thread-pending-request-question-title {
  @apply m-0 text-sm font-medium leading-5 break-words;
}

.thread-pending-request-question-text,
.thread-pending-request-question-description {
  @apply m-0 mt-1 text-xs leading-5 break-words;
  color: var(--codex-muted-text);
}

.thread-pending-request-validation-error {
  @apply m-0 mt-3 text-sm leading-5;
  color: var(--codex-change-removed);
}

.thread-pending-request-question-options,
.thread-pending-request-input-wrap {
  @apply mt-3 flex min-w-0 flex-col gap-1.5;
}

.thread-pending-request-link {
  @apply inline-flex w-fit max-w-full items-center rounded-full border px-3 py-1.5 text-sm break-words transition-colors;
  border-color: var(--codex-border-heavy);
  color: var(--codex-text);
}

.thread-pending-request-select-wrap {
  @apply flex min-w-0 flex-col gap-1.5;
}

.thread-pending-request-select-label {
  @apply text-xs leading-5;
  color: var(--codex-muted-text);
}

.thread-pending-request-select,
.thread-pending-request-input {
  @apply h-10 w-full min-w-0 rounded-lg border px-3 text-sm outline-none;
  border-color: var(--codex-border-heavy);
  background: var(--codex-bg);
  color: var(--codex-text);
}

.thread-pending-request-select:focus,
.thread-pending-request-input:focus,
.thread-pending-request-inline-input:focus-within {
  border-color: var(--codex-selected-border);
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: 1px;
}

.thread-pending-request-input::placeholder,
.thread-pending-request-inline-control::placeholder {
  color: var(--codex-muted-text);
}

.thread-pending-request-checkbox-row {
  @apply flex items-center gap-2 text-sm;
}

.thread-pending-request-checkbox {
  @apply size-4 rounded;
  accent-color: var(--codex-text);
}

.thread-pending-request-checkbox-label {
  @apply leading-5;
}

.thread-pending-request-actions,
.thread-pending-request-footer {
  @apply mt-3 flex flex-wrap items-center justify-end gap-2;
}

.thread-pending-request-footer--approval {
  @apply mt-0 items-stretch gap-2.5;
}

.thread-pending-request-primary,
.thread-pending-request-secondary {
  @apply min-h-10 shrink-0 cursor-pointer rounded-full border px-4 py-2 text-sm font-medium transition-colors;
}

.thread-pending-request-primary {
  border-color: transparent;
  background: var(--pending-request-primary);
  color: white;
}

.thread-pending-request-primary:hover {
  background: var(--pending-request-primary-hover);
}

.thread-pending-request-secondary {
  border-color: var(--codex-border-heavy);
  background: transparent;
  color: var(--codex-text);
}

.thread-pending-request-shell :is(button, summary, a):focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: 2px;
}

@media (max-width: 640px) {
  .thread-pending-request-shell {
    @apply px-3 py-3;
  }

  .thread-pending-request-footer--approval {
    @apply flex-wrap;
  }

  .thread-pending-request-inline-input {
    @apply basis-full;
  }
}
</style>
