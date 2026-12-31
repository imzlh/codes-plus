<template>
  <article class="tool-call" :class="{ 'tool-call-parent-agent': parentActivity }" :data-kind="data.kind" :data-status="data.status" :data-web-action="webKind">
    <div v-if="parentActivity" class="tool-call-parent-activity">
      <ul class="tool-call-agents" :aria-label="t('Agents')">
        <li v-for="agent in collabRows" :key="agent.threadId">
          <button
            type="button"
            class="tool-call-agent tool-call-parent-agent-row"
            :data-agent-status="agent.status"
            :aria-label="t('Open parent thread')"
            :data-tooltip="agent.agentPath || agent.displayName"
            @click="emit('selectThread', agent.threadId)"
          >
            <ThreadToolCallAvatar :seed="agent.threadId" />
            <span class="tool-call-agent-id">{{ parentActivityLabel(agent) }}</span>
            <IconCodexArrowTopRight class="tool-call-agent-open" />
          </button>
        </li>
      </ul>
    </div>
    <template v-else-if="data.subAgentActivity && !isCollabGroup">
      <button
        type="button"
        class="tool-call-subagent-activity-row"
        :aria-label="t('Open {agent} subagent', { agent: activityName(data.subAgentActivity) })"
        @click="emit('selectThread', data.subAgentActivity.agentThreadId)"
      >
        <svg v-if="data.subAgentActivity.isMessage" class="tool-call-subagent-activity-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m17 3-6 14-2.5-5.5L3 9l14-6ZM8.5 11.5 17 3" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" /></svg>
        <ThreadToolCallAvatar v-else :seed="data.subAgentActivity.agentThreadId" />
        <span>{{ standaloneActivityLabel }}</span>
      </button>
    </template>
    <template v-else-if="isCollabCard">
      <!-- A turn can contain several related multi-agent actions. Codex keeps
           those actions under one disclosure and only expands each action
           after the group itself is opened. -->
      <template v-if="isCollabGroup">
        <button
          class="tool-call-toggle tool-call-collab-toggle tool-call-collab-group-toggle"
          type="button"
          :data-tooltip="collabGroupLabel"
          :aria-expanded="expanded"
          :aria-controls="detailsId"
          @click="emit('toggle')"
        >
          <IconCodexChevronRight
            class="tool-call-chevron"
            :class="{ 'is-expanded': expanded }"
          />
          <span class="tool-call-collab-avatars" aria-hidden="true">
            <ThreadToolCallAvatar
              v-for="agent in collabGroupAgents.slice(0, 3)"
              :key="agent.threadId"
              :seed="agent.threadId"
            />
          </span>
          <span class="tool-call-name">{{ collabGroupLabel }}</span>
        </button>

        <ThreadDisclosure :id="detailsId" :expanded="expanded">
          <div class="tool-call-collab-events">
            <div v-if="collabGroupAgents.length" class="tool-call-collab-overview" :aria-label="t('Agents')">
              <div
                v-for="agent in collabGroupAgents"
                :key="'overview:' + agent.threadId"
                class="tool-call-collab-overview-row"
                :data-agent-status="agentStatusFor(agent)"
              >
                <span class="tool-call-collab-overview-status">{{ agentStatusLabel(agent) }}</span>
                <button
                  type="button"
                  class="tool-call-agent-link tool-call-collab-overview-link"
                  :aria-label="t('Open {agent} subagent', { agent: agentLinkName(agent) })"
                  :data-tooltip="agent.agentPath || agent.displayName"
                  @click="emit('selectThread', agent.threadId)"
                >{{ agent.agentPath || agentLinkName(agent) }}</button>
                <span
                  v-if="isAgentCompleted(agent) && collabRowActivitySummary(agent)"
                  class="tool-call-agent-activity-summary tool-call-collab-overview-summary"
                  :data-agent-activity-summary="agent.threadId"
                >{{ collabRowActivitySummary(agent) }}</span>
              </div>
            </div>
            <div v-for="event in collabVisibleEvents" :key="event.id" class="tool-call-collab-event">
              <button
                v-if="event.toolCall.subAgentActivity"
                type="button"
                class="tool-call-subagent-activity-row tool-call-collab-subagent-row"
                :aria-label="t('Open {agent} subagent', { agent: activityName(event.toolCall.subAgentActivity) })"
                @click="emit('selectThread', event.toolCall.subAgentActivity.agentThreadId)"
              >
                <svg v-if="event.toolCall.subAgentActivity.isMessage" class="tool-call-subagent-activity-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m17 3-6 14-2.5-5.5L3 9l14-6ZM8.5 11.5 17 3" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" /></svg>
                <ThreadToolCallAvatar v-else :seed="event.toolCall.subAgentActivity.agentThreadId" />
                <span>{{ activityLabelFor(event.toolCall) }}</span>
              </button>
              <button
                v-else
                type="button"
                class="tool-call-toggle tool-call-collab-event-toggle"
                :disabled="!collabEventCanExpand(event.toolCall)"
                :aria-expanded="collabEventCanExpand(event.toolCall) ? isCollabEventExpanded(event.id) : undefined"
                :aria-controls="collabEventCanExpand(event.toolCall) ? collabEventDetailsId(event.id) : undefined"
                @click="emit('toggleDetail', 'event:' + event.id)"
              >
                <IconCodexChevronRight
                  class="tool-call-chevron"
                  :class="{ 'is-expanded': isCollabEventExpanded(event.id), 'is-hidden': !collabEventCanExpand(event.toolCall) }"
                />
                <component :is="kindIconFor(event.toolCall)" class="tool-call-icon" />
                <span class="tool-call-name">{{ collabHeaderLabelFor(event.toolCall) }}</span>
                <span v-if="collabEventCountLabel(event.toolCall)" class="tool-call-collab-count">
                  {{ collabEventCountLabel(event.toolCall) }}
                </span>
              </button>
              <ThreadDisclosure
                v-if="!event.toolCall.subAgentActivity && collabEventCanExpand(event.toolCall)"
                :id="collabEventDetailsId(event.id)"
                class="tool-call-collab-event-details"
                :expanded="isCollabEventExpanded(event.id)"
              >
                <div v-if="collabRowsFor(event.toolCall).length > 0" class="tool-call-collab-rows">
                  <ul class="tool-call-agents" :aria-label="t('Agents')">
                    <li v-for="agent in collabRowsFor(event.toolCall)" :key="agent.threadId">
                      <div
                        class="tool-call-collab-row"
                        :data-agent-status="agent.status"
                      >
                        <span class="tool-call-collab-row-copy">
                          <span class="tool-call-collab-row-action">{{ collabRowActionFor(event.toolCall) }}</span>
                          <button
                            type="button"
                            class="tool-call-agent-link"
                            :aria-label="t('Open {agent} subagent', { agent: agentLinkName(agent) })"
                            :data-tooltip="agent.agentPath || agent.displayName"
                            @click="emit('selectThread', agent.threadId)"
                          >{{ agentLinkName(agent) }}</button>
                          <span
                            v-if="collabPromptIsEmbeddedFor(event.toolCall)"
                            class="tool-call-agent-message"
                            :data-tooltip="event.toolCall.detail"
                          >{{ collabRowPromptFor(event.toolCall) }}</span>
                          <span
                            v-else-if="collabRowSuffixFor(event.toolCall, agent)"
                            class="tool-call-agent-status"
                            :data-tooltip="collabRowSuffixFor(event.toolCall, agent)"
                          >{{ collabRowSuffixFor(event.toolCall, agent) }}</span>
                        </span>
                        <span
                          v-if="collabRowActivitySummary(agent)"
                          class="tool-call-agent-activity-summary"
                          :data-agent-activity-summary="agent.threadId"
                        >{{ collabRowActivitySummary(agent) }}</span>
                      </div>
                    </li>
                  </ul>
                </div>
                <p v-if="collabPromptMetaFor(event.toolCall)" class="tool-call-collab-prompt">
                  <span class="tool-call-collab-prompt-label">{{ t('Input') }}:</span> {{ collabPromptMetaFor(event.toolCall) }}
                </p>
              </ThreadDisclosure>
            </div>
          </div>
        </ThreadDisclosure>
      </template>
    </template>

    <template v-else>
      <button
        class="tool-call-toggle"
        type="button"
        :disabled="!hasDetails"
        :aria-expanded="hasDetails ? expanded : undefined"
        :aria-controls="hasDetails ? detailsId : undefined"
        :data-tooltip="webKind && data.detail ? data.detail : undefined"
        @click="emit('toggle')"
      >
        <IconCodexChevronRight
          class="tool-call-chevron"
          :class="{ 'is-expanded': expanded, 'is-hidden': !hasDetails }"
        />
        <component :is="kindIcon" class="tool-call-icon" />
        <ActivityLabelTransition
          v-if="live && liveLabel"
          class="tool-call-name"
          :message="liveLabel"
          :text-animations-enabled="textAnimationsEnabled"
        />
        <span v-else class="tool-call-name">{{ displayName }}</span>
        <span v-if="!webKind && (data.status === 'failed' || data.status === 'interrupted')" class="tool-call-status">
          <span class="tool-call-status-dot" aria-hidden="true" />
          {{ statusLabel }}
        </span>
      </button>
    </template>

    <ThreadDisclosure v-if="!isCollabCard && hasDetails" :id="detailsId" :expanded="expanded">
      <div class="tool-call-details">
        <section v-if="webKind === 'openPage' || webKind === 'findInPage'" class="tool-call-detail tool-call-page">
          <p v-if="data.pattern" class="tool-call-text">{{ data.pattern }}</p>
          <a v-if="pageLink" class="tool-call-url" :href="pageLink" target="_blank" rel="noopener noreferrer">{{ data.url }}</a>
          <p v-else-if="data.url" class="tool-call-text">{{ data.url }}</p>
        </section>
        <section v-else-if="detailText" class="tool-call-detail">
          <h4 class="tool-call-detail-label">{{ detailLabel }}</h4>
          <pre v-if="hasArguments" class="tool-call-input">{{ detailText }}</pre>
          <p v-else class="tool-call-text">{{ detailText }}</p>
        </section>
        <section v-if="extraQuery" class="tool-call-detail">
          <h4 class="tool-call-detail-label">{{ t('Search query') }}</h4>
          <p class="tool-call-text">{{ extraQuery }}</p>
        </section>
        <p v-if="actionLabel" class="tool-call-action">{{ t('Action') }}: {{ actionLabel }}</p>
        <section v-if="progress.length > 0" class="tool-call-detail">
          <h4 class="tool-call-detail-label">{{ t('Earlier progress') }}</h4>
          <ol class="tool-call-progress">
            <li v-for="(step, index) in progress" :key="index">{{ step }}</li>
          </ol>
        </section>
        <section v-if="hasOutput" class="tool-call-detail">
          <h4 v-if="hasContext" class="tool-call-detail-label">{{ t('Output') }}</h4>
          <ThreadToolOutput :message="message" :thread-id="threadId" :output="data.output" :disclosure="disclosure" />
        </section>
      </div>
    </ThreadDisclosure>
  </article>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import ThreadToolCallAvatar from './ThreadToolCallAvatar.vue'
import ThreadDisclosure from './ThreadDisclosure.vue'
import ThreadToolOutput from './ThreadToolOutput.vue'
import type { ItemDisclosure } from './threadDisclosureState'
import ActivityLabelTransition from './ActivityLabelTransition.vue'
import { joinSubagentSummaries } from './subagentStatus'
import { activitySummary } from './activitySummary'
import { webAction, webActivityHeading } from '../../utils/webActivity'
import { webPageLink } from '../../utils/webPageLink'
import { readSubagentActivitySummary, subagentActivitySummaryParts, type SubagentActivitySummary } from '../../api/subagentActivitySummary'
import type { UiMessage, UiSubAgentActivity, UiSubAgentGroup, UiToolCallData } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import {
  IconCodexArrowTopRight,
  IconCodexCheckCircle,
  IconCodexChevronRight,
  IconCodexGlobe,
  IconCodexHistory,
  IconCodexMcp,
  IconCodexMembers,
  IconCodexSearch,
} from '../icons/codex'

const props = withDefaults(defineProps<{
  data: UiToolCallData
  parentActivity?: boolean
  message?: UiMessage
  threadId?: string
  expanded?: boolean
  disclosure?: ItemDisclosure
  expandedDetails?: ReadonlySet<string>
  live?: boolean
  textAnimationsEnabled?: boolean
}>(), { expanded: false, live: false, textAnimationsEnabled: true })
const emit = defineEmits<{ selectThread: [threadId: string]; toggle: []; toggleDetail: [detail: string] }>()
const { t, uiLanguage } = useUiLanguage()
const detailsId = useId()
const webKind = computed(() => props.data.kind === 'webSearch' ? webAction(props.data.action) : undefined)
const pageLink = computed(() => webPageLink(props.data))

const kindIcon = computed(() => ({
  mcp: IconCodexMcp,
  collab: IconCodexMembers,
  webSearch: webKind.value === 'search' || webKind.value === 'findInPage' ? IconCodexSearch : IconCodexGlobe,
  review: IconCodexCheckCircle,
  contextCompaction: IconCodexHistory,
  generic: IconCodexMcp,
}[props.data.kind] ?? IconCodexMcp))
const statusLabel = computed(() => t(({
  inProgress: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  interrupted: 'Interrupted',
} as Record<string, string>)[props.data.status] ?? 'Unknown'))
const displayName = computed(() => webKind.value ? webActivityHeading(props.data, t)
  : props.data.subAgentActivity ? t('Agent activity') : t(props.data.name))
const liveLabel = computed(() => props.live && props.message
  ? activitySummary([props.message], true, uiLanguage.value, t).label
  : '')
const isCollabCard = computed(() => props.data.kind === 'collab')
const standaloneActivityLabel = computed(() => {
  const activity = props.data.subAgentActivity
  if (!activity) return ''
  const name = activity.displayName?.trim() || ''
  if (activity.isMessage) {
    return name
      ? t('Sent message to {agent}', { agent: name })
      : t('Sent message to parent')
  }
  const displayName = activityName(activity)
  return t({
    active: '{agent} started working',
    updated: '{agent} updated',
    interrupted: '{agent} interrupted',
    completed: '{agent} finished',
  }[activity.displayStatus ?? 'updated'], { agent: displayName })
})

type CollabDisplayRow = {
  threadId: string
  displayName: string
  agentPath: string | null
  status: string
  message: string | null
}

type CollabEventProjection = {
  id: string
  toolCall: UiToolCallData
  hidden?: boolean
}

/**
 * The normalizer attaches the related multi-agent events to the first visible
 * event. Keep this fallback for persisted messages that predate collabEvents.
 */
const rawCollabEvents = computed<CollabEventProjection[]>(() => (
  props.data.collabEvents ?? []
))
const groupRows = computed<UiSubAgentGroup[]>(() => props.data.subagentGroup ?? [])
const collabVisibleEvents = computed<CollabEventProjection[]>(() => {
  const visible = rawCollabEvents.value.filter((event) => !event.hidden)
  return visible.length > 0 ? visible : [{ id: props.message?.id ?? detailsId + '-event', toolCall: props.data }]
})
// The official renderer keeps a subagentGroup disclosure even when one
// visible action remains (for example spawn + a hidden lifecycle activity).
// Parent-thread activity is rendered as its own compact row instead.
const isCollabGroup = computed(() => isCollabCard.value && !props.parentActivity
  && (!props.data.subAgentActivity || rawCollabEvents.value.length > 0 || (props.data.subagentGroup?.length ?? 0) > 0))

const collabRows = computed<CollabDisplayRow[]>(() => rowsForToolCall(props.data))
const MAX_CHILD_SUMMARIES = 12
const CHILD_SUMMARY_CONCURRENCY = 4
const collabGroupAgents = computed<CollabDisplayRow[]>(() => {
  if (groupRows.value.length > 0) return collabRows.value
  const rows = new Map<string, CollabDisplayRow>()
  for (const event of collabVisibleEvents.value) {
    for (const agent of rowsForToolCall(event.toolCall)) rows.set(agent.threadId, agent)
  }
  return [...rows.values()]
})
const childActivitySummaries = ref<Record<string, SubagentActivitySummary | null>>({})
const activitySummaryOwnerKey = computed(() => [props.message?.turnId ?? '', props.message?.id ?? detailsId].join(':'))
const completedChildIds = computed(() => collabGroupAgents.value
  .filter((agent) => ['done', 'completed'].includes(statusForThread(props.data.turnSubagentStatuses, agent.threadId) ?? agent.status))
  .slice(0, MAX_CHILD_SUMMARIES)
  .map((agent) => agent.threadId))
const completedChildSummaryKey = computed(() => props.expanded && isCollabGroup.value
  ? activitySummaryOwnerKey.value + '\u0000' + completedChildIds.value.join('\u0000')
  : '')
let activitySummaryRevision = 0
let activitySummaryDisposed = false
watch(completedChildSummaryKey, async (key) => {
  const revision = ++activitySummaryRevision
  if (!key || typeof window === 'undefined') return
  const ids = completedChildIds.value
  const ownerKey = activitySummaryOwnerKey.value
  const results: Array<readonly [string, SubagentActivitySummary | null]> = []
  let nextIndex = 0
  await Promise.all(Array.from({ length: Math.min(CHILD_SUMMARY_CONCURRENCY, ids.length) }, async () => {
    while (nextIndex < ids.length) {
      const threadId = ids[nextIndex++]!
      results.push([threadId, await readSubagentActivitySummary(ownerKey, threadId)])
    }
  }))
  if (activitySummaryDisposed || revision !== activitySummaryRevision || !props.expanded) return
  const next = activitySummaryOwnerKey.value === ownerKey ? { ...childActivitySummaries.value } : {}
  for (const [threadId, summary] of results) next[ownerKey + '\u0000' + threadId] = summary
  const entries = Object.entries(next)
  if (entries.length > 24) {
    for (const [staleKey] of entries.slice(0, entries.length - 24)) delete next[staleKey]
  }
  childActivitySummaries.value = next
}, { immediate: true })
onBeforeUnmount(() => { activitySummaryDisposed = true; activitySummaryRevision += 1 })

const collabGroupLabel = computed(() => {
  const rows = collabGroupAgents.value
  if (rows.length === 0) return t('Agent activity')
  const byStatus = new Map<string, string[]>()
  for (const row of rows) {
    const status = statusForThread(props.data.turnSubagentStatuses, row.threadId) ?? row.status
    const names = byStatus.get(status) ?? []
    names.push(row.displayName)
    byStatus.set(status, names)
  }
  return joinSubagentSummaries(
    [...byStatus.entries()].map(([status, names]) => groupStatusSummary(status, names)),
    uiLanguage.value,
  )
})

function rowsForToolCall(toolCall: UiToolCallData): CollabDisplayRow[] {
  if (toolCall.subagentGroup && toolCall.subagentGroup.length > 0) {
    const rows = new Map<string, CollabDisplayRow>()
    for (const agent of toolCall.subagentGroup) {
      const threadId = normalizeThreadId(agent.threadId)
      if (!threadId || rows.has(threadId)) continue
      rows.set(threadId, {
        threadId,
        displayName: isKnownAgentName(agent.displayName) ? agent.displayName : t('Agent'),
        agentPath: agent.agentPath,
        status: String(agent.status),
        message: agent.message ?? null,
      })
    }
    return [...rows.values()]
  }
  const byId = new Map<string, CollabDisplayRow>()
  for (const agent of toolCall.agents ?? []) {
    const threadId = normalizeThreadId(agent.threadId)
    if (!threadId) continue
    byId.set(threadId, {
      threadId,
      displayName: toolCall.subAgentActivity?.displayName || t('Agent'),
      agentPath: toolCall.subAgentActivity?.agentPath ?? null,
      status: agent.status,
      message: agent.message,
    })
  }
  for (const threadId of receiverIdsForToolCall(toolCall)) {
    if (!byId.has(threadId)) byId.set(threadId, {
      threadId,
      displayName: toolCall.subAgentActivity?.displayName || t('Agent'),
      agentPath: toolCall.subAgentActivity?.agentPath ?? null,
      status: 'unknown',
      message: null,
    })
  }
  return receiverIdsForToolCall(toolCall).map((threadId) => byId.get(threadId)!)
}

function receiverIdsForToolCall(toolCall: UiToolCallData): string[] {
  return [...new Set([
    ...(toolCall.receiverThreadIds ?? []),
    ...(toolCall.agentIds ?? []),
    ...(toolCall.agents ?? []).map((agent) => agent.threadId),
  ]
    .map(normalizeThreadId)
    .filter(Boolean))]
    .sort()
}

function normalizeThreadId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function statusForThread(statuses: Record<string, string> | undefined, threadId: string): string | undefined {
  if (!statuses) return undefined
  const direct = statuses[threadId]
  if (direct) return direct
  const entry = Object.entries(statuses).find(([key]) => normalizeThreadId(key) === threadId)
  return entry?.[1]
}

function kindIconFor(toolCall: UiToolCallData) {
  return ({
    mcp: IconCodexMcp,
    collab: IconCodexMembers,
    webSearch: IconCodexGlobe,
    review: IconCodexCheckCircle,
    contextCompaction: IconCodexHistory,
    generic: IconCodexMcp,
  }[toolCall.kind] ?? IconCodexMcp)
}

function actionForToolCall(toolCall: UiToolCallData): string {
  const action = toolCall.action?.trim()
  if (action) return action
  const name = toolCall.name.toLowerCase()
  if (name.includes('spawn')) return 'spawnAgent'
  if (name.includes('send') || name.includes('message')) return 'sendInput'
  if (name.includes('resume')) return 'resumeAgent'
  if (name.includes('close')) return 'closeAgent'
  if (name.includes('wait')) return 'wait'
  return ''
}

function collabHeaderLabelFor(toolCall: UiToolCallData): string {
  if (toolCall.subAgentActivity) {
    const activity = toolCall.subAgentActivity
    if (activity.isMessage) {
      return activity.displayName
        ? t('Sent message to {agent}', { agent: activity.displayName })
        : t('Sent message to parent')
    }
    const name = activity.displayName || t('Agent')
    return t({
      started: '{agent} started working',
      interacted: '{agent} updated',
      interrupted: '{agent} interrupted',
      completed: '{agent} finished',
    }[activity.kind], { agent: name })
  }
  if (actionForToolCall(toolCall) === 'wait' && toolCall.status === 'failed' && collabRowsFor(toolCall).length === 0) {
    return t('Failed to wait')
  }
  const labels: Record<string, Record<string, string>> = {
    spawnAgent: { inProgress: 'Creating', completed: 'Created', failed: 'Failed to create', interrupted: 'Interrupted' },
    sendInput: { inProgress: 'Messaging', completed: 'Messaged', failed: 'Failed to message', interrupted: 'Interrupted' },
    sendMessage: { inProgress: 'Messaging', completed: 'Messaged', failed: 'Failed to message', interrupted: 'Interrupted' },
    followupTask: { inProgress: 'Messaging', completed: 'Messaged', failed: 'Failed to message', interrupted: 'Interrupted' },
    resumeAgent: { inProgress: 'Resuming', completed: 'Resumed', failed: 'Failed to resume', interrupted: 'Interrupted' },
    closeAgent: { inProgress: 'Closing', completed: 'Closed', failed: 'Failed to close', interrupted: 'Interrupted' },
    wait: { inProgress: 'Waiting for', completed: 'Waited for', failed: 'Failed to wait for', interrupted: 'Interrupted' },
    interruptAgent: { inProgress: 'Interrupting', completed: 'Interrupted', failed: 'Failed to interrupt', interrupted: 'Interrupted' },
    listAgents: { inProgress: 'Listing', completed: 'Listed', failed: 'Failed to list', interrupted: 'Interrupted' },
  }
  return t(labels[actionForToolCall(toolCall)]?.[toolCall.status] ?? toolCall.name)
}

function activityName(activity: UiSubAgentActivity): string {
  return activity.displayName?.trim() || t('Agent {id}', { id: shortId(activity.agentThreadId) })
}

function agentLinkName(agent: CollabDisplayRow): string {
  return isKnownAgentName(agent.displayName) ? agent.displayName : t('Agent {id}', { id: shortId(agent.threadId) })
}

function activityLabelFor(toolCall: UiToolCallData): string {
  const activity = toolCall.subAgentActivity
  if (!activity) return ''
  const name = activityName(activity)
  if (activity.isMessage) {
    return activity.displayName
      ? t('Sent message to {agent}', { agent: activity.displayName })
      : t('Sent message to parent')
  }
  return t({
    started: '{agent} started working',
    interacted: '{agent} updated',
    interrupted: '{agent} interrupted',
    completed: '{agent} finished',
  }[activity.kind], { agent: name })
}

function collabRowsFor(toolCall: UiToolCallData): CollabDisplayRow[] {
  return rowsForToolCall(toolCall)
}

function collabEventCountLabel(toolCall: UiToolCallData): string {
  const count = collabRowsFor(toolCall).length
  if (count === 0) return ''
  return count === 1 ? t('an agent') : t('{count} agents', { count })
}

function collabEventCanExpand(toolCall: UiToolCallData): boolean {
  // The official action disclosure disables expansion only for a wait with no
  // receiver rows. A failed empty wait remains visible for its error label.
  return !(actionForToolCall(toolCall) === 'wait' && collabRowsFor(toolCall).length === 0)
}

function collabEventDetailsId(id: string): string {
  return detailsId + '-collab-' + id.replace(/[^a-zA-Z0-9_-]/gu, '-')
}

function isCollabEventExpanded(id: string): boolean {
  return props.expandedDetails?.has('event:' + id) ?? false
}

function collabRowActionFor(toolCall: UiToolCallData): string {
  // Chinese puts “with the instructions” before the clickable agent name.
  if (uiLanguage.value === 'zh-CN' && actionForToolCall(toolCall) === 'spawnAgent' && collabPromptIsEmbeddedFor(toolCall)) {
    return t('Created with the following instructions')
  }
  return collabHeaderLabelFor(toolCall)
}

function collabPromptIsEmbeddedFor(toolCall: UiToolCallData): boolean {
  const prompt = toolCall.detail?.trim() ?? ''
  const action = actionForToolCall(toolCall)
  return Boolean(prompt) && ((action === 'spawnAgent' && toolCall.status === 'completed') || ['sendInput', 'sendMessage', 'followupTask'].includes(action))
}

function collabRowPromptFor(toolCall: UiToolCallData): string {
  if (!collabPromptIsEmbeddedFor(toolCall)) return ''
  const prompt = toolCall.detail?.trim() ?? ''
  const action = actionForToolCall(toolCall)
  if (action === 'spawnAgent') return t('with the instructions: {prompt}', { prompt })
  if (['sendInput', 'sendMessage', 'followupTask'].includes(action)) return t(': {prompt}', { prompt })
  return ''
}

function collabRowSuffixFor(toolCall: UiToolCallData, agent: CollabDisplayRow): string {
  const action = actionForToolCall(toolCall)
  if (['closeAgent', 'resumeAgent'].includes(action) || collabPromptIsEmbeddedFor(toolCall)) return ''
  const status = collabRowStatus(agent)
  if (!status) return ''
  const message = agent.message?.trim()
  return message ? t('({status}: {message})', { status, message }) : t('({status})', { status })
}

function collabRowActivitySummary(agent: CollabDisplayRow): string {
  const summary = childActivitySummaries.value[activitySummaryOwnerKey.value + '\u0000' + agent.threadId]
  return subagentActivitySummaryParts(summary)
    .map((part) => t(part.key, 'count' in part ? { count: part.count } : undefined))
    .join(' · ')
}

function collabPromptMetaFor(toolCall: UiToolCallData): string {
  const prompt = toolCall.detail?.trim() ?? ''
  return prompt && !collabPromptIsEmbeddedFor(toolCall) ? prompt : ''
}

function groupSummaryStatus(status: string): string {
  if (status === 'waiting' || status === 'pendingInit') return 'waiting'
  if (['running', 'working', 'active'].includes(status)) return 'started working'
  if (['updated'].includes(status)) return 'updated'
  if (['completed', 'done'].includes(status)) return 'finished'
  if (status === 'interrupted') return 'interrupted'
  if (['stopped', 'shutdown'].includes(status)) return 'stopped'
  if (['failed', 'errored'].includes(status)) return 'failed'
  if (['unavailable', 'notFound'].includes(status)) return 'unavailable'
  return 'updated'
}

function isKnownAgentName(name: string): boolean {
  return !!name.trim()
    && name !== t('Agent')
    && !/^Agent\s+[0-9a-f….-]+$/iu.test(name)
    && !/^智能体\s+[0-9a-f….-]+$/iu.test(name)
    && !/^[0-9a-f]{8}-[0-9a-f-]+$/iu.test(name)
}

function groupStatusSummary(status: string, names: string[]): string {
  const statusText = groupSummaryStatus(status)
  const subject = names.length <= 3 && names.every(isKnownAgentName)
    ? new Intl.ListFormat(uiLanguage.value, { type: 'conjunction' }).format(names)
    : names.length === 1 ? t('1 agent') : t('{count} agents', { count: names.length })
  return t('{agent} ' + statusText, { agent: subject })
}

function parentActivityLabel(agent: CollabDisplayRow): string {
  return agent.agentPath === '/root' || !isKnownAgentName(agent.displayName) ? t('Parent agent') : agent.displayName
}

const hasArguments = computed(() => props.data.kind === 'mcp' || props.message?.messageType === 'dynamicToolCall')
const detailText = computed(() => {
  if (webKind.value === 'search') return props.data.queries?.join('\n') || props.data.query || props.data.detail || ''
  if (webKind.value === 'openPage' || webKind.value === 'findInPage') return props.data.url || props.data.pattern || ''
  const value = props.data.detail?.trim() ?? ''
  if (!hasArguments.value) return value
  const input = value.startsWith('Input:') ? value.slice('Input:'.length).trimStart() : value
  return input === '{}' || input === 'null' ? '' : input
})
const extraQuery = computed(() => {
  if (webKind.value) return ''
  const query = props.data.query?.trim() ?? ''
  return query !== detailText.value ? query : ''
})
const detailLabel = computed(() => {
  if (hasArguments.value) return t('Input')
  if (props.data.kind === 'collab') return t('Prompt')
  if (webKind.value === 'search') return t((props.data.queries?.length ?? 0) > 1 ? 'Search queries' : 'Search query')
  return t('Details')
})
const actionLabel = computed(() => {
  return !webKind.value && props.data.action ? t(props.data.action) : ''
})
const progress = computed(() => props.data.progress ?? [])
const hasOutput = computed(() => Boolean(props.message?.outputDeferred || props.data.output))
const hasContext = computed(() => Boolean(detailText.value || extraQuery.value || actionLabel.value || progress.value.length))
const hasDetails = computed(() => hasContext.value || hasOutput.value)

function collabRowStatus(agent: CollabDisplayRow): string {
  if (agent.status === 'pendingInit') return t('pending init')
  if (agent.status === 'working') return t('running')
  if (agent.status === 'done') return t('completed')
  if (agent.status === 'failed') return t('errored')
  if (agent.status === 'shutdown') return t('stopped')
  if (agent.status === 'notFound') return t('not found')
  return agent.status === 'unknown' ? '' : t(agent.status)
}

function agentStatusFor(agent: CollabDisplayRow): string {
  return statusForThread(props.data.turnSubagentStatuses, agent.threadId) ?? agent.status
}

function agentStatusLabel(agent: CollabDisplayRow): string {
  const status = agentStatusFor(agent)
  if (status === 'done') return t('Completed')
  if (status === 'working') return t('Running')
  if (status === 'waiting') return t('Waiting')
  if (status === 'failed') return t('Failed')
  if (status === 'interrupted') return t('Interrupted')
  if (status === 'stopped') return t('Stopped')
  if (status === 'unavailable') return t('Unavailable')
  return status === 'updated' || status === 'unknown' ? '' : t(status)
}

function isAgentCompleted(agent: CollabDisplayRow): boolean {
  const status = agentStatusFor(agent)
  return status === 'done' || status === 'completed'
}

function shortId(value: string): string {
  return value.length > 16 ? value.slice(0, 8) + '…' + value.slice(-5) : value
}

</script>

<style scoped>
@reference "tailwindcss";

.tool-call {
  min-width: 0;
  margin: 0;
  color: var(--codex-activity-text);
  font-size: var(--codex-chat-font-size, 14px);
  line-height: 22px;
}
.tool-call[data-kind='collab'] { margin: 0; }
.tool-call-parent-activity { margin: 0 0 4px; padding-inline-start: 16px; }
.tool-call-parent-agent { width: 100%; }
.tool-call-toggle,
.tool-call-agent,
.tool-call-subagent-activity-row {
  appearance: none;
  display: inline-flex;
  width: auto;
  max-width: 100%;
  min-width: 0;
  min-height: 24px;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 22px;
  text-align: start;
  cursor: pointer;
}
.tool-call-toggle:hover:not(:disabled),
.tool-call-toggle:focus-visible,
.tool-call-agent:hover,
.tool-call-agent:focus-visible,
.tool-call-subagent-activity-row:hover,
.tool-call-subagent-activity-row:focus-visible {
  color: var(--codex-text);
  outline: none;
}
.tool-call-toggle:disabled { cursor: default; }
.tool-call-chevron {
  order: 10;
  flex: 0 0 13px;
  width: 13px;
  height: 13px;
  margin-inline-start: 2px;
  opacity: 0;
  transition: opacity 150ms ease, transform 150ms ease;
}
.tool-call-toggle:hover .tool-call-chevron,
.tool-call-toggle:focus-visible .tool-call-chevron,
.tool-call-chevron.is-expanded { opacity: .8; }
.tool-call-chevron.is-expanded { transform: rotate(90deg); }
.tool-call-chevron.is-hidden { display: none; }
.tool-call-icon,
.tool-call-subagent-activity-icon { flex: 0 0 16px; width: 16px; height: 16px; color: currentColor; }
.tool-call-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 400;
}
.tool-call-page { display: grid; gap: 3px; }
.tool-call-url { width: fit-content; max-width: 100%; color: var(--codex-link-text, var(--codex-text)); overflow-wrap: anywhere; }
.tool-call-url:hover, .tool-call-url:focus-visible { text-decoration: underline; text-underline-offset: 3px; }
.tool-call-status { flex: 0 0 auto; font-size: 12px; opacity: .8; }
.tool-call-collab-toggle,
.tool-call-collab-group-toggle { width: fit-content; max-width: 100%; }
.tool-call-collab-avatars { display: inline-flex; flex: 0 0 auto; align-items: center; padding-inline-start: 2px; }
.tool-call-collab-count { flex: 0 0 auto; opacity: .72; }
.tool-call-collab-events {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  margin-top: 12px;
  margin-inline-start: 8px;
  padding-inline-start: 16px;
}
.tool-call-collab-overview { display: grid; gap: 4px; min-width: 0; margin-bottom: 8px; }
.tool-call-collab-overview-row { display: flex; min-width: 0; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; font-size: 12px; line-height: 16px; }
.tool-call-collab-overview-status { flex: 0 0 auto; color: var(--codex-text); font-weight: 500; }
.tool-call-collab-overview-link { max-width: min(100%, 32rem); color: var(--codex-link-text, var(--codex-text)); }
.tool-call-collab-overview-summary { flex: 0 1 100%; margin-inline-start: 0; }
.tool-call-collab-event { min-width: 0; }
.tool-call-collab-event-toggle { width: fit-content; max-width: 100%; }
.tool-call-collab-event-details { min-width: 0; }
.tool-call-collab-rows { margin: 0; }
.tool-call-collab-row { display: flex; width: 100%; min-width: 0; min-height: 22px; flex-direction: column; align-items: flex-start; justify-content: center; }
.tool-call-collab-row-copy { display: inline-flex; min-width: 0; max-width: 100%; align-items: baseline; gap: 5px; overflow: hidden; white-space: nowrap; }
.tool-call-collab-row-action { flex: 0 0 auto; }
.tool-call-agent-link { flex: 0 0 auto; max-width: 50%; overflow: hidden; border: 0; border-radius: 2px; padding: 0; background: transparent; color: inherit; font: inherit; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
.tool-call-agent-link:hover { color: var(--codex-text); }
.tool-call-agent-link:focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: 1px; }
.tool-call-collab-row .tool-call-agent-message,
.tool-call-collab-row .tool-call-agent-status { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .67; }
.tool-call-agent-activity-summary { max-width: 100%; overflow: hidden; color: var(--codex-muted-text); font-size: 12px; line-height: 16px; text-overflow: ellipsis; white-space: nowrap; }
.tool-call-collab-prompt { max-width: 100%; margin: 2px 0; overflow: hidden; opacity: .72; text-overflow: ellipsis; white-space: nowrap; }
.tool-call-collab-prompt-label { opacity: .8; }
.tool-call-subagent-activity-row { width: fit-content; max-width: 100%; }
.tool-call-parent-agent-row { width: fit-content; }
.tool-call-parent-agent-row .tool-call-agent-status,
.tool-call-agent-open { opacity: 0; }
.tool-call-parent-agent-row:hover .tool-call-agent-open,
.tool-call-parent-agent-row:focus-visible .tool-call-agent-open,
.tool-call-agent:hover .tool-call-agent-open,
.tool-call-agent:focus-visible .tool-call-agent-open { opacity: .8; }
.tool-call-agent-list { margin: 0; }
.tool-call-agent-count { margin: 0; }
.tool-call-agents { display: grid; gap: 1px; margin: 0; padding: 0; list-style: none; }
.tool-call-agent { width: 100%; }
.tool-call-agent-id { min-width: 0; overflow: hidden; color: inherit; text-overflow: ellipsis; white-space: nowrap; }
.tool-call-agent-message,
.tool-call-agent-status { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tool-call-agent-open { width: 13px; height: 13px; flex: 0 0 13px; margin-inline-start: auto; }
.tool-call-details {
  display: grid;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
  margin: 4px 0 8px 24px;
  padding: 8px 0 8px 16px;
  background: transparent;
}
.tool-call-detail-label { margin: 0; opacity: .72; font-size: 12px; font-weight: 400; }
.tool-call-input { max-height: 240px; margin: 0; overflow: auto; color: var(--codex-text); font: 12px/1.5 var(--codex-code-font-family); white-space: pre-wrap; overflow-wrap: anywhere; }
.tool-call-text, .tool-call-action { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.tool-call-progress { display: grid; gap: 3px; margin: 0; padding-inline-start: 16px; font-size: 12px; }
.tool-call-detail { min-width: 0; }
.tool-call-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
@media (prefers-reduced-motion: reduce) { .tool-call-chevron { transition: none; } }
</style>
