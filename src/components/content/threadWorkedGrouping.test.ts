import { describe, expect, it } from 'vitest'
import { computed, reactive } from 'vue'
import type { UiLiveOverlay, UiMessage } from '../../types/codex'
import {
  activityGroupNeedsDisclosure,
  buildConversationEntries,
  createConversationEntriesProjector,
  groupOwnsLiveActivity,
  liveTurnErrorEntryIndex,
  liveActivityState,
} from './threadWorkedGrouping'
import { findWorkedAnswerIndex, publicReasoningSummary } from '../../utils/turnActivity'

function assistantMessage(
  id: string,
  text: string,
  options: { phase?: string; messageType?: string; turnId?: string } = {},
): UiMessage {
  return {
    id,
    role: 'assistant',
    text,
    messageType: options.messageType ?? 'agentMessage',
    turnId: options.turnId ?? 'turn-1',
    turnIndex: 0,
    ...(options.phase ? { phase: options.phase } : {}),
  }
}

function workedMessage(turnId = 'turn-1'): UiMessage {
  return {
    id: `turn-summary:${turnId}`,
    role: 'system',
    text: 'Worked for 1m 1s',
    messageType: 'worked',
    turnId,
    turnIndex: 0,
  }
}

function commandMessage(
  id: string,
  turnId = 'turn-1',
  status: 'inProgress' | 'completed' = 'completed',
): UiMessage {
  return {
    id,
    role: 'system',
    text: 'rg -n worked src',
    messageType: 'commandExecution',
    turnId,
    turnIndex: 0,
    commandExecution: {
      command: 'rg -n worked src',
      cwd: '/tmp/project',
      status,
      aggregatedOutput: 'src/App.vue:1:worked',
      exitCode: status === 'completed' ? 0 : null,
    },
  }
}

function toolMessage(
  id: string,
  kind: 'mcp' | 'generic' | 'webSearch' | 'collab',
  turnId = 'turn-1',
): UiMessage {
  return {
    id,
    role: 'system',
    text: 'Tool activity',
    messageType: kind === 'collab' ? 'collabAgentToolCall' : 'mcpToolCall',
    turnId,
    turnIndex: 0,
    toolCall: { kind, name: id, status: 'completed' },
  }
}

function userMessage(id: string, turnId: string, text: string): UiMessage {
  return { id, role: 'user', text, messageType: 'userMessage', turnId, turnIndex: 0 }
}

function overlay(overrides: Partial<UiLiveOverlay> = {}): UiLiveOverlay {
  return { activityLabel: 'Thinking', errorText: '', turnId: 'turn-1', ...overrides }
}

function ids(entries: ReturnType<typeof buildConversationEntries>): string[] {
  return entries.map((entry) => {
    if (entry.stopped) return entry.id
    if (entry.worked) return entry.worked.id
    const group = entry.groups[0]!
    return `${group.kind}:${group.messages[0]!.id}`
  })
}

describe('buildConversationEntries', () => {
  it('anchors a live turn error to the last transcript segment, including re-steered segments', () => {
    const entries = buildConversationEntries([
      userMessage('question', 'turn-1', 'Inspect the project'),
      commandMessage('first-work'),
      userMessage('steer', 'turn-1', 'Continue'),
      commandMessage('second-work'),
      assistantMessage('answer', 'Done.', { phase: 'final_answer' }),
      workedMessage(),
    ])
    expect(liveTurnErrorEntryIndex(entries, 'turn-1')).toBe(entries.length - 1)
    expect(liveTurnErrorEntryIndex(entries, 'unknown-turn')).toBe(-1)
    expect(liveTurnErrorEntryIndex(entries, '')).toBe(entries.length - 1)
    expect(liveTurnErrorEntryIndex([], 'turn-1')).toBe(-1)
  })

  it('keeps a file edit visible without a patch and avoids a redundant disclosure for one file', () => {
    const edit: UiMessage = {
      id: 'patch', role: 'system', text: '', messageType: 'fileChange', turnId: 'turn-1', fileChangeStatus: 'inProgress', fileChanges: [],
    }
    const changes: UiMessage['fileChanges'] = ['app.ts', 'lib.ts'].map(path => ({
      path, operation: 'update', diff: '+new', addedLineCount: 1, removedLineCount: 0,
    }))
    for (const fileChanges of [[], changes.slice(0, 1), changes]) {
      const group = buildConversationEntries([{ ...edit, fileChanges }], overlay())[0].groups[0]
      expect(group.kind).toBe('activity')
      expect(activityGroupNeedsDisclosure(group)).toBe(fileChanges.length > 1)
    }
    for (const fileChangeStatus of ['failed', 'declined'] as const) {
      const entries = buildConversationEntries([edit, { ...edit, fileChangeStatus }, commandMessage('test')])
      expect(entries[0].groups[0].messages.map(message => message.id)).toEqual(['patch', 'test'])
      expect(entries[0].groups[0].messages[0].fileChangeStatus).toBe(fileChangeStatus)
    }
  })

  it('creates one chronological Worked activity row for contiguous exploration calls', () => {
    const entries = buildConversationEntries([
      userMessage('user', 'turn-1', 'Inspect the project'),
      commandMessage('command-1'),
      commandMessage('command-2'),
      toolMessage('mcp-1', 'mcp'),
      assistantMessage('final', 'Implemented.', { phase: 'final_answer' }),
      workedMessage(),
    ])

    expect(ids(entries)).toEqual(['message:user', 'turn-summary:turn-1', 'message:final'])
    expect(entries[1]?.groups.map((group) => group.messages.map((message) => message.id))).toEqual([
      ['command-1', 'command-2', 'mcp-1'],
    ])
    expect(entries[1]?.groups.map((group) => group.kind)).toEqual(['activity'])
    expect(entries[1]?.worked?.id).toBe('turn-summary:turn-1')
  })

  it('preserves progress boundaries and source order inside the Worked disclosure', () => {
    const entries = buildConversationEntries([
      commandMessage('command-before'),
      assistantMessage('commentary', 'Checked the first path.', { phase: 'commentary' }),
      toolMessage('search', 'webSearch'),
      toolMessage('delegation', 'collab'),
      commandMessage('command-after'),
      workedMessage(),
      assistantMessage('final', 'Done.', { phase: 'final_answer' }),
    ])

    expect(ids(entries)).toEqual(['turn-summary:turn-1', 'message:final'])
    expect(entries[0]?.groups.map((group) => group.messages.map((message) => message.id))).toEqual([
      ['command-before'],
      ['commentary'],
      ['search'],
      ['delegation'],
      ['command-after'],
    ])
    expect(entries[0]?.groups.map((group) => group.kind)).toEqual([
      'activity', 'message', 'activity', 'message', 'activity',
    ])
  })

  it('folds commentary even when no tools ran, but never creates an empty disclosure', () => {
    const commentary = assistantMessage('commentary', 'Checking the options.', { phase: 'commentary' })
    const final = assistantMessage('final', 'Done.', { phase: 'final_answer' })
    const active = buildConversationEntries([commentary, final], overlay())
    const settled = buildConversationEntries([commentary, workedMessage(), final])
    expect(active[0].streaming).toBe(true)
    expect(settled[0].streaming).toBe(false)
    for (const entries of [active, settled]) {
      expect(ids(entries)).toEqual(['turn-summary:turn-1', 'message:final'])
      expect(entries[0].groups).toMatchObject([{ collapsible: true, messages: [commentary] }])
    }
    expect(ids(buildConversationEntries([workedMessage(), final]))).toEqual(['message:final'])
  })

  it('keeps a partial answer visible while tools run and then folds it with its own work', () => {
    const partial = assistantMessage('partial', 'First pass complete.', { phase: 'partial_answer' })
    const activity = [commandMessage('inspect'), partial, commandMessage('fix')]
    const live = buildConversationEntries(activity, overlay())
    expect(ids(live)).toEqual(['activity:inspect', 'message:partial', 'activity:fix'])

    const final = assistantMessage('answer', 'All checks passed.', { phase: 'final_answer' })
    const settled = buildConversationEntries([...activity, workedMessage(), final])
    expect(ids(settled)).toEqual(['turn-summary:turn-1', 'message:answer'])
    expect(settled[0].groups.filter(group => group.collapsible).flatMap(group => group.messages)).toEqual(activity)
  })

  it('shows progress while running, then folds the entire long process around the tools in order', () => {
    const prompt = userMessage('ask', 'turn-1', 'Inspect the model.')
    const progress = Array.from({ length: 13 }, (_, i) => [
      assistantMessage('note-' + i, 'Checking part ' + i, { phase: 'commentary' }),
      commandMessage('inspect-' + i),
    ]).flat()
    const live = buildConversationEntries([prompt, ...progress], overlay())
    expect(live.some(entry => entry.worked)).toBe(false)
    expect(live.flatMap(entry => entry.groups.flatMap(group => group.messages))).toEqual([prompt, ...progress])

    const entries = buildConversationEntries([
      prompt, ...progress, workedMessage(), assistantMessage('final', 'Done.', { phase: 'final_answer' }),
    ])
    expect(ids(entries)).toEqual(['message:ask', 'turn-summary:turn-1', 'message:final'])
    expect(entries[1].worked?.text).toBe('Worked for 1m 1s')
    expect(entries[1].groups.filter(group => group.collapsible).flatMap(group => group.messages)).toEqual(progress)
  })

  it.each(['mcp', 'generic', 'webSearch'] as const)('does not wrap a single running %s card in a second disclosure', kind => {
    const tool = toolMessage('lookup', kind)
    tool.toolCall = { kind, name: 'Lookup', status: 'inProgress', detail: '{"query":"needle"}', query: 'needle' }
    const group = buildConversationEntries([tool], overlay())[0]!.groups[0]!

    expect(group.messages).toEqual([tool])
    expect(activityGroupNeedsDisclosure(group)).toBe(false)
  })

  it('appends a stopped status after the preserved tool groups without folding work under it', () => {
    const stopped: UiMessage = {
      id: 'turn-summary:turn-1', turnId: 'turn-1', turnIndex: 0, role: 'system',
      messageType: 'worked', text: 'You stopped after 12s',
    }
    const entries = buildConversationEntries([
      userMessage('ask', 'turn-1', 'Inspect the project'),
      commandMessage('read'), toolMessage('lookup', 'mcp'), stopped,
    ])
    const status = entries.at(-1)

    expect(ids(entries)).toEqual(['message:ask', 'activity:read', 'stopped:turn-summary:turn-1'])
    expect(entries.slice(0, -1).every(entry => !entry.worked && !entry.stopped)).toBe(true)
    expect(entries[1]?.groups[0]?.messages.map(message => message.id)).toEqual(['read', 'lookup'])
    expect(activityGroupNeedsDisclosure(entries[1]!.groups[0]!)).toBe(true)
    expect(status?.stopped).toBe(stopped)
    expect(status?.groups[0]?.messages).toEqual([stopped])
    expect(status?.worked).toBeUndefined()
  })

  it('gives each steering prompt its own process without assigning it the whole turn duration', () => {
    const items = [
      userMessage('question', 'turn-1', 'Review the layout'),
      commandMessage('files'), commandMessage('source'),
      userMessage('steer', 'turn-1', 'Continue'),
      toolMessage('docs', 'mcp'), commandMessage('test'),
      assistantMessage('progress', 'Tests passed.', { phase: 'commentary' }),
      userMessage('steer-again', 'turn-1', 'Continue'),
      commandMessage('build'),
    ]
    const live = buildConversationEntries(items, overlay())
    const runs = live.flatMap(entry => entry.groups).filter(group => group.kind === 'activity')
    expect(runs.map(group => group.messages.map(message => message.id))).toEqual([
      ['files', 'source'], ['docs', 'test'], ['build'],
    ])
    expect(runs.map(group => activityGroupNeedsDisclosure(group))).toEqual([true, true, false])
    expect(live.some(entry => entry.worked)).toBe(false)

    const final = assistantMessage('answer', 'Done.', { phase: 'final_answer' })
    const settled = buildConversationEntries([...items, workedMessage(), final])
    const worked = settled.filter(entry => entry.worked)
    expect(worked.map(entry => entry.groups.flatMap(group => group.messages.map(message => message.id)))).toEqual([
      ['files', 'source'], ['docs', 'test', 'progress'], ['build'],
    ])
    expect(new Set(worked.map(entry => entry.id)).size).toBe(3)
    expect(worked.map(entry => entry.worked?.text)).toEqual(['Worked', 'Worked', 'Worked'])
    const allGroups = settled.flatMap(entry => entry.groups)
    expect(allGroups.filter(group => !group.collapsible).flatMap(group => group.messages.map(message => message.id)))
      .toEqual(['question', 'steer', 'steer-again', 'answer'])
    expect(allGroups.flatMap(group => group.messages)).toEqual([...items, final])
  })

  it('keeps the correction and the following work together across a late result and an empty steer segment', () => {
    const first = commandMessage('inspect', 'turn-1', 'inProgress')
    const items = [
      userMessage('ask', 'turn-1', 'Fix card layout.'),
      assistantMessage('intro', 'Checking the cards.'), first,
      userMessage('clarify', 'turn-1', 'Not that.'),
      userMessage('correction', 'turn-1', 'Why is the thumbnail squeezed?'),
      assistantMessage('explain', 'I stretched the image.', { phase: 'commentary' }),
      commandMessage('fix'), assistantMessage('verify', 'I will verify the ratio.'),
      commandMessage('check'), commandMessage('inspect'),
      assistantMessage('result', 'The image is cropped proportionally.'),
    ]
    const entries = buildConversationEntries([...items, workedMessage()])
    expect(entries.map(entry => entry.worked ? 'work' : entry.groups[0].messages[0].id)).toEqual([
      'ask', 'work', 'clarify', 'correction', 'work', 'result',
    ])
    expect(entries[1].groups.flatMap(group => group.messages)).toEqual([items[1], commandMessage('inspect')])
    expect(entries[4].groups.flatMap(group => group.messages)).toEqual(items.slice(5, 9))
    expect(entries[4].groups[0].sourceIndex).toBe(5)
    expect(entries.filter(entry => entry.worked).every(entry => entry.groups.every(group => group.collapsible))).toBe(true)
  })

  it('keeps an earlier final visible and folds both tool runs only after the steered answer starts', () => {
    const pending = [
      commandMessage('before'),
      assistantMessage('first', 'First result.', { phase: 'final_answer' }),
      userMessage('steer', 'turn-1', 'Check the other files too'),
      assistantMessage('progress', 'Checking.', { phase: 'commentary' }),
      commandMessage('after'),
    ]
    expect(buildConversationEntries(pending, overlay()).some(entry => entry.worked)).toBe(false)
    const partial = assistantMessage('last', 'Both', { messageType: 'agentMessage.live' })
    expect(buildConversationEntries([...pending, partial], overlay()).some(entry => entry.worked)).toBe(false)

    const final = assistantMessage('last', 'Both checked.', { phase: 'final_answer' })
    const active = buildConversationEntries([...pending, final], overlay())
    const settled = buildConversationEntries([...pending, workedMessage(), final])
    expect(active[0]).toMatchObject({ streaming: true, worked: { text: 'Worked' } })
    expect(settled[0]).toMatchObject({ streaming: false, worked: { text: 'Worked' } })
    expect(ids(settled)).toEqual(ids(active))
    for (const entries of [active, settled]) {
      expect(entries.filter(entry => entry.worked)).toHaveLength(2)
      const groups = entries.flatMap(entry => entry.groups)
      expect(groups.flatMap(group => group.messages)).toEqual([...pending, final])
      expect(groups.filter(group => group.collapsible).map(group => group.messages[0].id)).toEqual(['before', 'progress', 'after'])
    }
  })

  it('exposes source positions and collapsible flags around interleaved persistent items', () => {
    const plan: UiMessage = {
      id: 'plan',
      role: 'assistant',
      text: 'Plan',
      messageType: 'plan',
      turnId: 'turn-1',
      plan: { steps: [{ step: 'Inspect', status: 'completed' }] },
    }
    const generatedImage: UiMessage = {
      id: 'generated-image',
      role: 'assistant',
      text: '',
      messageType: 'imageView',
      generatedImage: true,
      images: ['data:image/png;base64,aGVsbG8='],
      turnId: 'turn-1',
    }
    const entries = buildConversationEntries([
      commandMessage('command-before'),
      plan,
      generatedImage,
      commandMessage('command-after'),
      workedMessage(),
      assistantMessage('final', 'Done.', { phase: 'final_answer' }),
    ])

    expect(ids(entries)).toEqual(['turn-summary:turn-1', 'message:final'])
    expect(entries[0]?.groups.map((group) => ({
      sourceIndex: group.sourceIndex,
      collapsible: group.collapsible,
      messages: group.messages.map((message) => message.id),
    }))).toEqual([
      { sourceIndex: 0, collapsible: true, messages: ['command-before'] },
      { sourceIndex: 1, collapsible: false, messages: ['plan'] },
      { sourceIndex: 2, collapsible: false, messages: ['generated-image'] },
      { sourceIndex: 3, collapsible: true, messages: ['command-after'] },
    ])
  })

  it('keeps inspected images in image groups and generated images as different standalone items', () => {
    const viewed: UiMessage = {
      id: 'viewed-image', role: 'assistant', text: '', images: ['/viewed.png'], messageType: 'imageView', turnId: 'turn-1',
    }
    const secondViewed: UiMessage = {
      id: 'second-viewed-image', role: 'assistant', text: '', images: ['/another.png'], messageType: 'imageView', turnId: 'turn-1',
    }
    const generated: UiMessage = {
      id: 'generated-image', role: 'assistant', text: '', images: ['data:image/png;base64,aGVsbG8='],
      generatedImage: true, messageType: 'imageView', turnId: 'turn-1',
    }
    const generatedByTool: UiMessage = {
      id: 'image-generation', role: 'assistant', text: '', images: ['data:image/png;base64,aGVsbG8='],
      generatedImage: true, messageType: 'imageGeneration', turnId: 'turn-1',
    }
    const entries = buildConversationEntries([viewed, secondViewed, generated, generatedByTool])

    expect(ids(entries)).toEqual(['image:viewed-image', 'message:generated-image', 'message:image-generation'])
    expect(entries[0]?.groups[0]).toMatchObject({ kind: 'image', messages: [viewed, secondViewed] })
    expect(entries[1]?.groups[0]).toMatchObject({ kind: 'message', messages: [generated] })
    expect(entries[2]?.groups[0]).toMatchObject({ kind: 'message', messages: [generatedByTool] })
    expect(activityGroupNeedsDisclosure(entries[0]!.groups[0]!)).toBe(true)
  })

  it.each(['completed', 'failed', 'interrupted'] as const)('keeps a %s image call visible at its original position through steering and folding', status => {
    const start: UiMessage = {
      ...toolMessage('generate', 'generic'), messageType: 'imageGeneration',
      toolCall: { kind: 'generic', name: 'Image generation', status: 'inProgress' },
    }
    const prompt = userMessage('steer', 'turn-1', 'Keep the lines thin.')
    const live = overlay({ activityLabel: 'Calling tool' })
    const active = buildConversationEntries([commandMessage('before'), start, prompt], live)
    expect(ids(active)).toEqual(['activity:before', 'message:generate', 'message:steer'])
    expect(activityGroupNeedsDisclosure(active[1].groups[0])).toBe(false)
    expect(liveActivityState(active, live, false)).toEqual({ groupId: 'message:generate', label: '' })
    expect(liveActivityState(active, live, true)).toEqual({ groupId: '', label: '' })

    const result: UiMessage = status === 'completed'
      ? { id: start.id, turnId: start.turnId, role: 'assistant', text: '', messageType: 'imageView', generatedImage: true, images: ['/result.png'] }
      : { ...start, toolCall: { ...start.toolCall!, status } }
    const done = buildConversationEntries([start, result], live)
    expect(liveActivityState(done, live, false)).toEqual({ groupId: '', label: '' })
    const next = overlay({ activityLabel: 'Checking the result' })
    expect(liveActivityState(done, next, false).label).toBe('Checking the result')
    const history = buildConversationEntries([
      commandMessage('before'), start, prompt, commandMessage('after'), result,
      workedMessage(), assistantMessage('final', 'Done.', { phase: 'final_answer' }),
    ])
    expect(history.flatMap(entry => entry.groups.map(group => [group.id, group.collapsible]))).toEqual([
      ['activity:before', true], ['message:generate', false], ['message:steer', false], ['activity:after', true], ['message:final', false],
    ])
    expect(history[1].groups[0].messages).toEqual([result])
    expect(history[1].worked).toBeUndefined()
    expect(history[2].worked).toBeUndefined()
  })

  it('uses only a terminal phase-less historical reply as the final-answer fallback', () => {
    const historicalReply = assistantMessage('legacy-final', 'Completed without an explicit phase.')
    const entries = buildConversationEntries([commandMessage('command'), workedMessage(), historicalReply])
    expect(ids(entries)).toEqual(['turn-summary:turn-1', 'message:legacy-final'])

    const commentaryOnly = assistantMessage('commentary', 'Still working.', { phase: 'commentary' })
    const noReply = buildConversationEntries([commandMessage('command'), commentaryOnly])
    expect(ids(noReply)).toEqual(['activity:command', 'message:commentary'])
    expect(noReply.every((entry) => !entry.worked)).toBe(true)

    const phaseLessIntermediate = assistantMessage('phase-less-intermediate', 'Looking at the options.')
    const laterTool = commandMessage('later-command')
    const final = assistantMessage('actual-final', 'Implemented.', { phase: 'final_answer' })
    const explicitEntries = buildConversationEntries([phaseLessIntermediate, laterTool, workedMessage(), final])
    expect(ids(explicitEntries)).toEqual(['turn-summary:turn-1', 'message:actual-final'])
    expect(explicitEntries[0]?.groups.map((group) => group.messages.map((message) => message.id))).toEqual([
      ['phase-less-intermediate'], ['later-command'],
    ])
  })

  it('synthesizes Worked for an active final answer but not for an interrupted turn', () => {
    const command = commandMessage('command')
    const liveFinal = assistantMessage('streaming-final', 'I have finished the change.', {
      phase: 'final_answer',
      messageType: 'agentMessage.live',
    })
    const active = buildConversationEntries([command, liveFinal], overlay())
    expect(ids(active)).toEqual(['turn-summary:turn-1', 'message:streaming-final'])
    expect(active[0]?.worked?.text).toBe('Worked')

    const interrupted = buildConversationEntries([command, liveFinal], overlay({ errorText: 'Interrupted by user' }))
    expect(ids(interrupted)).toEqual(['activity:command', 'message:streaming-final'])
    expect(interrupted.every((entry) => !entry.worked)).toBe(true)
  })

  it('hides recovered retries without creating an empty Worked disclosure', () => {
    const attempt: UiMessage = {
      id: 'attempt', turnId: 'turn-1', role: 'system', messageType: 'turnError', text: 'Reconnecting 1/5',
      turnError: { message: 'Reconnecting 1/5', additionalDetails: 'HTTP 503', willRetry: true },
    }
    const final = assistantMessage('answer', 'Recovered.', { phase: 'final_answer' })
    expect(findWorkedAnswerIndex([attempt, final])).toBe(-1)
    for (const entries of [
      buildConversationEntries([attempt, final], overlay()),
      buildConversationEntries([attempt, workedMessage(), final]),
    ]) {
      expect(ids(entries)).toEqual(['message:answer'])
      expect(entries[0].groups[0].messages).toEqual([final])
    }
  })

  it('keeps retry records out of pending and interrupted history and preserves the terminal failure', () => {
    const attempt: UiMessage = {
      id: 'attempt', turnId: 'turn-1', role: 'system', messageType: 'turnError', text: 'Reconnecting 1/5',
      turnError: { message: 'Reconnecting 1/5', willRetry: true },
    }
    const failure: UiMessage = { ...attempt, id: 'failed', text: 'Failed', turnError: { message: 'Failed', willRetry: false } }
    const partial = assistantMessage('partial', 'Started to reply.', { phase: 'final_answer' })
    expect(findWorkedAnswerIndex([failure, partial])).toBe(-1)
    expect(buildConversationEntries([attempt], overlay())).toEqual([])
    expect(ids(buildConversationEntries([attempt, partial]))).toEqual(['message:partial'])
    expect(ids(buildConversationEntries([attempt, partial, failure]))).toEqual(['message:partial', 'message:failed'])
    const promoted = { ...failure, id: 'turn-error:attempt:promoted' }
    expect(buildConversationEntries([attempt, partial, promoted]).at(-1)?.groups[0].messages).toEqual([promoted])
    const laterAnswer = assistantMessage('later-answer', 'A separate request succeeded.', { turnId: 'turn-2', phase: 'final_answer' })
    expect(buildConversationEntries([failure, laterAnswer]).flatMap(entry => entry.groups.flatMap(group => group.messages)))
      .toEqual([failure, laterAnswer])
  })

  it('leaves only the live overlay to show the current retry when cached attempts differ', () => {
    const matching: UiMessage = {
      id: 'matching', turnId: 'turn-1', role: 'system', messageType: 'turnError', text: 'HTTP 503',
      turnError: { turnId: 'turn-1', message: 'HTTP 503', additionalDetails: 'upstream', willRetry: true },
    }
    const later: UiMessage = {
      id: 'later', turnId: 'turn-1', role: 'system', messageType: 'turnError', text: 'HTTP 502',
      turnError: { turnId: 'turn-1', message: 'HTTP 502', additionalDetails: 'different attempt', willRetry: true },
    }
    const liveError = { turnId: 'turn-1', message: 'HTTP 503', additionalDetails: 'upstream', willRetry: true }
    const entries = buildConversationEntries([matching, later], overlay({ errorText: liveError.message, error: liveError }))
    expect(entries).toEqual([])
  })

  it('keeps the steered work disclosures in place while a streaming answer reconnects', () => {
    const items = [
      userMessage('ask', 'turn-1', 'Review the change'),
      commandMessage('read'),
      userMessage('steer', 'turn-1', 'Check the tests too'),
      assistantMessage('note', 'Checking tests.', { phase: 'commentary' }),
      commandMessage('test'),
      assistantMessage('answer', 'The change', { phase: 'final_answer', messageType: 'agentMessage.live' }),
    ]
    const active = buildConversationEntries(items, overlay())
    expect(active.filter(entry => entry.worked)).toHaveLength(2)
    const error = { turnId: 'turn-1', message: 'Reconnecting 1/5', willRetry: true }
    const retry = overlay({ errorText: error.message, error })
    const entries = buildConversationEntries(items, retry)
    expect(entries).toEqual(active)
    expect(liveTurnErrorEntryIndex(entries, error.turnId)).toBe(entries.length - 1)
    expect(liveActivityState(entries, retry, false)).toEqual({ groupId: '', label: '' })

    const failed = overlay({ errorText: 'Failed', error: { message: 'Failed', willRetry: false } })
    expect(buildConversationEntries(items, failed).some(entry => entry.worked)).toBe(false)
  })

  it('does not reopen an older Worked turn when an active overlay has no turn id', () => {
    const entries = buildConversationEntries([
      commandMessage('old-command'),
      workedMessage(),
      assistantMessage('old-final', 'Already done.', { phase: 'final_answer' }),
    ], overlay({ turnId: undefined, activityLabel: 'Thinking' }))

    expect(entries.some((entry) => entry.worked)).toBe(true)
    expect(entries.find((entry) => entry.worked)?.streaming).toBe(false)
  })

  it('groups assistant commentary and tools under the streaming disclosure while the final is arriving', () => {
    const command = commandMessage('command')
    const commentary = assistantMessage('commentary', 'The implementation is in place.', { phase: 'commentary' })
    const liveFinal = assistantMessage('streaming-final', 'Now I am verifying it.', {
      phase: 'final_answer',
      messageType: 'agentMessage.live',
    })
    const active = buildConversationEntries([command, commentary, liveFinal], overlay())

    expect(ids(active)).toEqual(['turn-summary:turn-1', 'message:streaming-final'])
    expect(active[0]?.groups.map((group) => group.messages.map((message) => message.id))).toEqual([['command'], ['commentary']])

    const progress = commandMessage('streaming-command', 'turn-1', 'inProgress')
    const overlayState = liveActivityState(
      buildConversationEntries([progress], overlay({ activityLabel: 'Running command' })),
      overlay({ activityLabel: 'Running command' }),
      false,
    )
    expect(overlayState).toEqual({ groupId: 'activity:streaming-command', label: '' })
  })

  it('keeps collaboration delegation as a separate folded action', () => {
    const entries = buildConversationEntries([
      commandMessage('command-before'),
      toolMessage('delegation', 'collab'),
      commandMessage('command-after'),
      workedMessage(),
      assistantMessage('final', 'Done.', { phase: 'final_answer' }),
    ])

    expect(ids(entries)).toEqual(['turn-summary:turn-1', 'message:final'])
    expect(entries[0]?.groups.map((group) => group.messages.map((message) => message.id))).toEqual([
      ['command-before'],
      ['delegation'],
      ['command-after'],
    ])
    expect(entries[0]?.groups.map((group) => group.kind)).toEqual(['activity', 'message', 'activity'])
    expect(entries[0]?.groups.map((group) => group.collapsible)).toEqual([true, true, true])
  })

  it('keeps a delegation row persistent when it splits two folded tool runs', () => {
    const entries = buildConversationEntries([
      commandMessage('before'),
      toolMessage('delegation', 'collab'),
      commandMessage('after'),
      workedMessage(),
      assistantMessage('final', 'Done.', { phase: 'final_answer' }),
    ])
    const worked = entries.find((entry) => entry.worked)
    expect(worked?.groups.map((group) => ({ kind: group.kind, collapsible: group.collapsible }))).toEqual([
      { kind: 'activity', collapsible: true },
      { kind: 'message', collapsible: true },
      { kind: 'activity', collapsible: true },
    ])
  })

  it('keeps child lifecycle activity persistent while folding its parent action', () => {
    const lifecycle: UiMessage = {
      id: 'delegation-lifecycle',
      role: 'system',
      text: 'Agent started working',
      messageType: 'subAgentActivity',
      turnId: 'turn-1',
      toolCall: {
        kind: 'collab', name: 'Agent started working', status: 'completed',
        subAgentActivity: { agentThreadId: 'agent-1', kind: 'started', displayName: 'Agent 1' },
      },
    }
    const entries = buildConversationEntries([
      toolMessage('delegation-action', 'collab'),
      lifecycle,
      workedMessage(),
      assistantMessage('final', 'Done.', { phase: 'final_answer' }),
    ])
    const worked = entries.find((entry) => entry.worked)
    expect(worked?.groups.map((group) => group.collapsible)).toEqual([true])
    expect(entries.find((entry) => entry.groups[0]?.messages[0]?.id === lifecycle.id)?.worked).toBeUndefined()
  })

  it('renders older messages and grouping by turn without merging different turns', () => {
    const entries = buildConversationEntries([
      commandMessage('old-command', 'turn-1'),
      workedMessage('turn-1'),
      assistantMessage('old-final', 'Done.', { phase: 'final_answer', turnId: 'turn-1' }),
      commandMessage('new-command', 'turn-2'),
      workedMessage('turn-2'),
      assistantMessage('new-final', 'Done again.', { phase: 'final_answer', turnId: 'turn-2' }),
    ])

    expect(ids(entries)).toEqual(['turn-summary:turn-1', 'message:old-final', 'turn-summary:turn-2', 'message:new-final'])
    expect(entries[0]?.groups[0]?.messages.map((message) => message.id)).toEqual(['old-command'])
    expect(entries[2]?.groups[0]?.messages.map((message) => message.id)).toEqual(['new-command'])
  })

  it('updates repeated calls at their first position without collapsing distinct calls', () => {
    const entries = buildConversationEntries([
      toolMessage('wait-1', 'collab'),
      toolMessage('wait-2', 'collab'),
      toolMessage('wait-1', 'collab'),
    ])

    expect(ids(entries)).toEqual(['message:wait-1', 'message:wait-2'])
  })

  it('keeps multiple unkeyed transcript rows instead of collapsing them by the empty id', () => {
    const first: UiMessage = {
      id: '', turnId: 'turn-1', turnIndex: 0, role: 'system', text: 'first newer item',
      messageType: 'futureTool', isUnhandled: true,
    }
    const second: UiMessage = {
      id: '', turnId: 'turn-1', turnIndex: 0, role: 'system', text: 'second newer item',
      messageType: 'futureTool', isUnhandled: true,
    }
    const entries = buildConversationEntries([first, second])
    expect(entries.flatMap(entry => entry.groups.flatMap(group => group.messages.map(message => message.text))))
      .toEqual(['first newer item', 'second newer item'])
    expect(new Set(entries.map(entry => entry.id)).size).toBe(entries.length)
  })

  it('keeps a late MCP failure between commentaries and apart from the next tool group, live and in Worked', () => {
    const before = assistantMessage('before', 'Checking what is available.', { phase: 'commentary' })
    const after = assistantMessage('after', 'Now testing it.', { phase: 'commentary' })
    const start = toolMessage('inspect', 'mcp')
    start.toolCall!.status = 'inProgress'
    const failed = toolMessage('inspect', 'mcp')
    failed.toolCall!.status = 'failed'
    failed.toolCall!.output = 'Unavailable'
    const calls = [toolMessage('test', 'generic'), commandMessage('verify')]
    const input = [before, start, after, ...calls, failed]
    const live = buildConversationEntries(input, overlay())
    const final = assistantMessage('final', 'Finished.', { phase: 'final_answer' })
    const history = buildConversationEntries([...input, workedMessage(), final])

    expect(live.map(entry => entry.groups[0].messages)).toEqual([[before], [failed], [after], calls])
    expect(live.map(entry => activityGroupNeedsDisclosure(entry.groups[0]))).toEqual([false, false, false, true])
    expect(ids(history)).toEqual(['turn-summary:turn-1', 'message:final'])
    expect(history[0].groups.map(group => [group.collapsible, group.messages])).toEqual([
      [true, [before]], [true, [failed]], [true, [after]], [true, calls],
    ])
  })

  it('keeps repeated item IDs distinct across turns, including history with only a turn index', () => {
    const old = toolMessage('probe', 'mcp', 'turn-1')
    const current = toolMessage('probe', 'mcp', 'turn-2')
    current.toolCall!.status = 'inProgress'
    const items = [old, current, { ...old, turnId: undefined, turnIndex: 2 }, { ...old, turnId: undefined, turnIndex: 3 }]
    expect(buildConversationEntries(items).map(entry => entry.groups[0].messages)).toEqual(items.map(item => [item]))
  })

  it('does not shimmer an older same-ID group when the current turn is active', () => {
    const old = commandMessage('same-id', 'turn-old')
    const current = commandMessage('same-id', 'turn-current', 'inProgress')
    const live = overlay({ turnId: 'turn-current', activityLabel: 'Running command' })
    const entries = buildConversationEntries([old, current], live)
    const state = liveActivityState(entries, live, false)

    expect(state).toEqual({ groupId: 'activity:same-id', label: '' })
    expect(groupOwnsLiveActivity(entries[0].groups[0], state, live)).toBe(false)
    expect(groupOwnsLiveActivity(entries[1].groups[0], state, live)).toBe(true)
  })
})

describe('createConversationEntriesProjector', () => {
  function flatten(entries: ReturnType<typeof buildConversationEntries>): UiMessage[] {
    return entries.flatMap(entry => entry.groups.flatMap(group => group.messages))
  }

  it('preserves every unchanged historical entry, group array and group during live text and tool updates', () => {
    const project = createConversationEntriesProjector()
    const history = Array.from({ length: 100 }, (_, index) => [
      userMessage('prompt-' + index, 'history-' + index, 'Question ' + index),
      assistantMessage('reply-' + index, 'Answer ' + index, { turnId: 'history-' + index, phase: 'final_answer' }),
    ]).flat()
    const command = commandMessage('live-command', 'live', 'inProgress')
    const reply = assistantMessage('live-reply', 'First', { turnId: 'live', phase: 'commentary' })
    const live = overlay({ turnId: 'live' })
    const before = project([...history, command, reply], live, 'thread')
    const updated = [
      { ...command, commandExecution: { ...command.commandExecution!, aggregatedOutput: 'new output' } },
      { ...reply, text: 'First update' },
    ]
    const after = project([...history, ...updated], live, 'thread')

    expect(after).toEqual(buildConversationEntries([...history, ...updated], live))
    for (let index = 0; index < 200; index++) {
      expect(after[index]).toBe(before[index])
      expect(after[index].groups).toBe(before[index].groups)
      expect(after[index].groups[0]).toBe(before[index].groups[0])
      expect(after[index].groups[0].messages).toBe(before[index].groups[0].messages)
    }
    expect(after.at(-1)).not.toBe(before.at(-1))
    expect(project([...history, ...updated], { ...live, activityLabel: 'Checking output', activityDetails: ['A new label'] }, 'thread')).toBe(after)
  })

  it('reuses unaffected entries within the live turn while text and a later command change', () => {
    const project = createConversationEntriesProjector()
    const prompt = userMessage('ask', 'turn-1', 'Inspect')
    const finished = commandMessage('finished')
    const commentary = assistantMessage('commentary', 'The first command finished.', { phase: 'commentary' })
    const running = commandMessage('running', 'turn-1', 'inProgress')
    const reply = assistantMessage('reply', 'Checking', { phase: 'commentary' })
    const live = overlay()
    const messages = [prompt, finished, commentary, running, reply]
    const before = project(messages, live, 'thread')
    const changedReply = { ...reply, text: 'Checking the next step' }
    const textMessages = [...messages.slice(0, -1), changedReply]
    const afterText = project(textMessages, live, 'thread')

    expect(afterText).toEqual(buildConversationEntries(textMessages, live))
    for (let index = 0; index < before.length - 1; index++) {
      expect(afterText[index]).toBe(before[index])
      expect(afterText[index].groups).toBe(before[index].groups)
    }
    expect(afterText.at(-1)).not.toBe(before.at(-1))
    expect(flatten(before).at(-1)?.text).toBe('Checking')

    const changedCommand = { ...running, commandExecution: { ...running.commandExecution!, aggregatedOutput: 'new output' } }
    const outputMessages = [prompt, finished, commentary, changedCommand, changedReply]
    const afterOutput = project(outputMessages, live, 'thread')
    expect(afterOutput).toEqual(buildConversationEntries(outputMessages, live))
    for (const index of [0, 1, 2, 4]) expect(afterOutput[index]).toBe(afterText[index])
    expect(afterOutput[3]).not.toBe(afterText[3])
    expect(afterOutput[3].groups[0].messages).toEqual([changedCommand])
    expect(afterText[3].groups[0].messages[0].commandExecution?.aggregatedOutput).not.toBe('new output')
  })

  it('retains folded work and its synthetic marker during answer deltas, then replaces only the changed group', () => {
    const project = createConversationEntriesProjector()
    const prompt = userMessage('ask', 'turn-1', 'Inspect')
    const command = commandMessage('read')
    const commentary = assistantMessage('commentary', 'Read the source.', { phase: 'commentary' })
    const answer = assistantMessage('answer', 'Done', { phase: 'final_answer' })
    const live = overlay()
    const before = project([prompt, command, commentary, answer], live, 'thread')
    const updatedAnswer = { ...answer, text: 'Done. The result is ready.' }
    const textMessages = [prompt, command, commentary, updatedAnswer]
    const afterText = project(textMessages, live, 'thread')
    expect(afterText).toEqual(buildConversationEntries(textMessages, live))
    expect(afterText[0]).toBe(before[0])
    expect(afterText[1]).toBe(before[1])
    expect(afterText[1].worked).toBe(before[1].worked)
    expect(afterText[2]).not.toBe(before[2])

    const updatedCommand = { ...command, commandExecution: { ...command.commandExecution!, aggregatedOutput: 'corrected output' } }
    const outputMessages = [prompt, updatedCommand, commentary, updatedAnswer]
    const afterOutput = project(outputMessages, live, 'thread')
    expect(afterOutput).toEqual(buildConversationEntries(outputMessages, live))
    expect(afterOutput[1]).not.toBe(afterText[1])
    expect(afterOutput[1].groups[0]).not.toBe(afterText[1].groups[0])
    expect(afterOutput[1].groups[1]).toBe(afterText[1].groups[1])
    expect(afterOutput[1].worked).toBe(afterText[1].worked)
    expect(afterOutput[2]).toBe(afterText[2])

    const marker = workedMessage()
    const settledMessages = [prompt, updatedCommand, commentary, updatedAnswer, marker]
    const settled = project(settledMessages, null, 'thread')
    expect(settled).toEqual(buildConversationEntries(settledMessages))
    expect(settled[1].worked).toBe(marker)
    expect(settled[1]).not.toBe(afterOutput[1])
    expect(settled[1].streaming).toBe(false)
  })

  it('invalidates reused groups for in-place structural edits and stopped transitions', () => {
    const project = createConversationEntriesProjector()
    const prompt = userMessage('ask', 'turn-1', 'Inspect')
    const command = commandMessage('read')
    const commentary = assistantMessage('commentary', 'Checking', { phase: 'commentary' })
    const live = overlay()
    const messages = [prompt, command, commentary]
    const before = project(messages, live, 'thread')
    command.id = 'renamed-read'
    const renamed = project(messages, live, 'thread')
    expect(renamed).toEqual(buildConversationEntries(messages, live))
    expect(renamed[0]).toBe(before[0])
    expect(renamed[1]).not.toBe(before[1])
    expect(renamed[1].groups[0].id).toBe('activity:renamed-read')
    expect(renamed[2]).toBe(before[2])

    commentary.phase = 'final_answer'
    const folded = project(messages, live, 'thread')
    expect(folded).toEqual(buildConversationEntries(messages, live))
    expect(folded[1].worked).toBeDefined()
    expect(folded[1].groups[0]).not.toBe(renamed[1].groups[0])
    const marker = { ...workedMessage(), text: 'You stopped after 8s' }
    const stoppedMessages = [...messages, marker]
    const stopped = project(stoppedMessages, null, 'thread')
    expect(stopped).toEqual(buildConversationEntries(stoppedMessages))
    expect(stopped.some(entry => entry.worked)).toBe(false)
    expect(stopped.at(-1)?.stopped).toBe(marker)
    expect(flatten(stopped)).toEqual(stoppedMessages)
  })

  it('updates a replayed completion in an older steered turn while retaining the untouched newer turn', () => {
    const project = createConversationEntriesProjector()
    const first = [
      userMessage('ask', 'turn-1', 'Inspect'), commandMessage('read', 'turn-1', 'inProgress'),
      userMessage('steer', 'turn-1', 'Check tests'), commandMessage('test'),
      workedMessage(), assistantMessage('answer', 'Done', { phase: 'final_answer' }),
    ]
    const second = [userMessage('newer', 'turn-2', 'Next'), commandMessage('newer-read', 'turn-2', 'inProgress')]
    const live = overlay({ turnId: 'turn-2' })
    const before = project([...first, ...second], live)
    const completion = commandMessage('read')
    const messages = [...first, ...second, completion]
    const after = project(messages, live)

    expect(after).toEqual(buildConversationEntries(messages, live))
    expect(flatten(after).filter(message => message.id === 'read')).toEqual([completion])
    expect(flatten(after).findIndex(message => message.id === 'read')).toBe(1)
    expect(after.slice(-2).every((entry, index) => entry === before[before.length - 2 + index])).toBe(true)
    expect(after[1]).not.toBe(before[1])
  })

  it('repartitions an optimistic prompt when it gains its turn ID in place', () => {
    const project = createConversationEntriesProjector()
    const prompt = userMessage('pending', '', 'Continue')
    const command = commandMessage('read')
    const answer = assistantMessage('answer', 'Done', { phase: 'final_answer' })
    const messages = [prompt, command, workedMessage(), answer]
    const before = project(messages, overlay())
    prompt.turnId = 'turn-1'
    const after = project(messages, overlay())
    expect(after).toEqual(buildConversationEntries(messages, overlay()))
    expect(after[0]).not.toBe(before[0])
    expect(flatten(after)).toEqual([prompt, command, answer])
    expect(project([{ ...prompt }, ...messages.slice(1)], overlay())).toEqual(after)
  })

  it('tracks in-place visibility and folding changes through consecutive Vue cache hits', () => {
    const project = createConversationEntriesProjector()
    const state = reactive({
      live: overlay(),
      messages: [commandMessage('read'), assistantMessage('reply', 'Checking', { phase: 'commentary' })],
    })
    const entries = computed(() => project(state.messages, state.live, 'thread'))
    expect(entries.value.some(entry => entry.worked)).toBe(false)
    // A status-only label is not a grouping dependency. Replace the array
    // to force actual recomputations with unchanged message references.
    state.messages = state.messages.slice()
    const cached = entries.value
    state.messages = state.messages.slice()
    expect(entries.value).toBe(cached)
    state.messages[1].phase = 'final_answer'
    expect(entries.value).toEqual(buildConversationEntries(state.messages, state.live))
    expect(entries.value.some(entry => entry.worked)).toBe(true)
    state.messages[1].text = ''
    expect(flatten(entries.value).map(message => message.id)).toEqual(['read'])
    state.messages[1].text = 'Done'
    expect(entries.value.some(entry => entry.worked)).toBe(true)

    const edit: UiMessage = { id: 'edit', role: 'system', text: '', messageType: 'fileChange', turnId: 'turn-1', fileChangeStatus: 'inProgress' }
    state.messages.splice(0, state.messages.length, edit)
    expect(flatten(entries.value).map(message => message.id)).toEqual(['edit'])
    state.messages = state.messages.slice()
    void entries.value
    state.messages[0].fileChangeStatus = 'completed'
    expect(entries.value).toEqual([])
    state.messages[0].fileChangeStatus = 'failed'
    expect(flatten(entries.value).map(message => message.id)).toEqual(['edit'])
  })

  it('changes a live tail into history and handles retry filtering, interruption and real Worked replacement', () => {
    const project = createConversationEntriesProjector()
    const command = commandMessage('read')
    const answer = assistantMessage('answer', 'Done', { phase: 'final_answer' })
    const base = [command, answer]
    const active = project(base, overlay())
    expect(active[0].streaming).toBe(true)
    const retryError = { turnId: 'turn-1', message: 'Reconnecting', additionalDetails: 'HTTP 503', willRetry: true }
    const attempt: UiMessage = { id: 'retry', role: 'system', text: retryError.message, messageType: 'turnError', turnId: 'turn-1', turnError: retryError }
    const retryLive = overlay({ errorText: retryError.message, error: retryError })
    expect(project([...base, attempt], retryLive)).toBe(active)
    const changedRetry = { ...retryError, additionalDetails: 'Different attempt' }
    const changedLive = overlay({ errorText: changedRetry.message, error: changedRetry })
    expect(project([...base, attempt], changedLive)).toEqual(buildConversationEntries([...base, attempt], changedLive))
    expect(project(base, overlay({ errorText: 'Failed' })).some(entry => entry.worked)).toBe(false)
    const settledMessages = [command, workedMessage(), answer]
    const settled = project(settledMessages, null)
    expect(settled).toEqual(buildConversationEntries(settledMessages))
    expect(settled[0].worked).toBe(settledMessages[1])
    expect(settled[0].streaming).toBe(false)
    const liveAgain = project(base, overlay())
    const extended = [...base, userMessage('later', 'turn-2', 'Next')]
    const after = project(extended, overlay())
    expect(after).toEqual(buildConversationEntries(extended, overlay()))
    expect(after[0]).not.toBe(liveAgain[0])
    expect(after.some(entry => entry.worked)).toBe(false)
  })

  it('preserves partial work on stop and persistent plan, generated-image and subagent rows', () => {
    const project = createConversationEntriesProjector()
    const partial = assistantMessage('partial', 'First pass', { phase: 'partial_answer' })
    const command = commandMessage('read')
    project([command, partial], overlay())
    const stopped = { ...workedMessage(), text: 'You stopped after 8s' }
    const stoppedMessages = [command, partial, stopped]
    const stoppedEntries = project(stoppedMessages)
    expect(stoppedEntries).toEqual(buildConversationEntries(stoppedMessages))
    expect(flatten(stoppedEntries)).toEqual(stoppedMessages)
    expect(stoppedEntries.at(-1)?.stopped).toBe(stopped)

    const plan: UiMessage = { id: 'plan', role: 'assistant', text: 'Plan', messageType: 'plan', turnId: 'turn-1', plan: { steps: [{ step: 'Inspect', status: 'completed' }] } }
    const image: UiMessage = { id: 'image', role: 'assistant', text: '', images: ['/result.webp'], generatedImage: true, messageType: 'imageView', turnId: 'turn-1' }
    const agent: UiMessage = { ...toolMessage('agent', 'collab'), toolCall: { kind: 'collab', name: 'Worker', status: 'completed', subAgentActivity: { agentThreadId: 'child' } } }
    const messages = [command, plan, image, agent, commandMessage('test'), workedMessage(), assistantMessage('answer', 'Done', { phase: 'final_answer' })]
    const entries = project(messages)
    expect(entries).toEqual(buildConversationEntries(messages))
    const groups = entries.flatMap(entry => entry.groups)
    expect(groups.filter(group => !group.collapsible).flatMap(group => group.messages.map(message => message.id))).toEqual(['plan', 'image', 'agent', 'answer'])
    expect(project(messages)).toBe(entries)
  })

  it('keeps repeated contiguous segments and no-ID rows distinct across pagination and rollback', () => {
    const project = createConversationEntriesProjector()
    const first = commandMessage('same', 'repeat')
    const anonymousA = assistantMessage('', 'Unknown A', { turnId: 'middle' })
    const anonymousB = assistantMessage('', 'Unknown B', { turnId: 'middle' })
    const last = commandMessage('other', 'repeat')
    const indexed = { ...assistantMessage('indexed', 'Indexed'), turnId: undefined, turnIndex: 7 }
    const messages = [first, anonymousA, anonymousB, last, indexed]
    const before = project(messages)
    expect(project(messages)).toBe(before)
    expect(flatten(before)).toEqual(messages)
    const earlier = userMessage('earlier', 'earlier-turn', 'Earlier')
    const prepended = project([earlier, ...messages])
    expect(prepended.slice(1).every((entry, index) => entry === before[index])).toBe(true)
    expect(prepended).toEqual(buildConversationEntries([earlier, ...messages]))
    const rolledBack = project([earlier, first])
    expect(rolledBack[1]).toBe(before[0])
    const restored = project([earlier, ...messages])
    expect(restored).toEqual(prepended)
    expect(restored[1]).toBe(before[0])
    expect(restored[2]).not.toBe(before[1])
    const switched = project([earlier, ...messages], null, 'different-thread')
    expect(switched).toEqual(restored)
    expect(switched[1]).not.toBe(restored[1])
    expect(project([earlier, ...messages], null, 'different-thread')).toBe(switched)
  })
})

describe('liveActivityState', () => {
  it('shows compaction independently of an earlier tool or final message in the same turn', () => {
    const live = overlay({ activityLabel: 'Compacting context' })
    for (const last of [commandMessage('build', 'turn-1', 'inProgress'), assistantMessage('final', 'Done.', { phase: 'final_answer' })]) {
      const entries = buildConversationEntries([last], live)
      expect(liveActivityState(entries, live, false)).toEqual({ groupId: '', label: 'Compacting context' })
      expect(liveActivityState(entries, { ...live, errorText: 'Interrupted' }, false)).toEqual({ groupId: '', label: '' })
    }
  })

  it('does not flash generic progress after a compacted item or hide a new summary', () => {
    const entries = buildConversationEntries([{
      id: 'compact', turnId: 'turn-1', role: 'system', messageType: 'contextCompaction', text: 'Context compacted',
      toolCall: { kind: 'contextCompaction', name: 'Context compacted', status: 'completed' },
    }])
    expect(liveActivityState(entries, overlay(), false)).toEqual({ groupId: '', label: '' })
    const followUp = overlay({ activityLabel: 'Working', activityDetails: ['Reading the file'] })
    expect(liveActivityState(entries, followUp, false)).toEqual({ groupId: '', label: 'Reading the file' })
  })

  it('does not allow config or internal metadata to replace public progress', () => {
    const entries = buildConversationEntries([userMessage('user', 'turn-1', 'Inspect this')])
    for (const activityLabel of ['Thinking', 'Checking the current tool group', 'Model rerouted']) {
      const live = overlay({ activityLabel, activityDetails: ['Model: gpt-5.5', 'Speed: Standard'] })
      expect(liveActivityState(entries, live, false)).toEqual({ groupId: '', label: activityLabel })
    }
    const plan = overlay({ activityLabel: 'Planning', activityDetails: ['Inspect the composer'] })
    expect(liveActivityState(entries, plan, false)).toEqual({ groupId: '', label: 'Inspect the composer' })
  })

  it('uses public activity detail when an external active turn has no turn id', () => {
    const final = assistantMessage('final', 'Previous answer.', { phase: 'final_answer' })
    const live: UiLiveOverlay = { activityLabel: 'Working', activityDetails: ['Checking grouped activity'], errorText: '' }
    expect(liveActivityState(buildConversationEntries([final]), live, false))
      .toEqual({ groupId: '', label: 'Checking grouped activity' })
  })
  it('keeps a running activity silent when it owns the live heading', () => {
    const live = overlay({ activityLabel: 'Running command' })
    const entries = buildConversationEntries([commandMessage('command', 'turn-1', 'inProgress')], live)
    expect(liveActivityState(entries, live, false)).toEqual({ groupId: 'activity:command', label: '' })
  })

  it('keeps a later command group live while an earlier answer streams', () => {
    const writing = overlay({ activityLabel: 'Writing response' })
    const reply = assistantMessage('reply', 'Partial answer', { messageType: 'agentMessage.live', phase: 'final_answer' })
    const before = [commandMessage('inspect'), reply, commandMessage('build')]
    const messages = [...before, commandMessage('check', 'turn-1', 'inProgress')]
    const entries = buildConversationEntries(messages, writing)
    const active = { groupId: 'activity:build', label: '' }
    const idle = { groupId: '', label: '' }
    expect(liveActivityState(entries, overlay({ activityLabel: 'Running command' }), false)).toEqual(active)
    expect(liveActivityState(entries, writing, false)).toEqual(active)
    expect(liveActivityState(entries, writing, true)).toEqual(idle)
    expect(liveActivityState(entries, { ...writing, errorText: 'Reconnecting' }, false)).toEqual(idle)
    const done = buildConversationEntries([...before, commandMessage('check')], writing)
    expect(liveActivityState(done, writing, false)).toEqual(idle)
    const laterReply = assistantMessage('later', 'New reply', { messageType: 'agentMessage.live', phase: 'final_answer' })
    for (const next of [laterReply, userMessage('steer', 'turn-1', 'Revise the answer')]) {
      const updated = buildConversationEntries([...messages, next], writing)
      expect(liveActivityState(updated, writing, false)).toEqual(idle)
    }
  })

  it('does not let an unrelated command claim a new response before its first text', () => {
    const writing = overlay({ activityLabel: 'Writing response' })
    const command = commandMessage('check', 'turn-1', 'inProgress')
    const earlier = assistantMessage('earlier', 'Earlier answer', { messageType: 'agentMessage.live', turnId: 'turn-2' })
    const settled = assistantMessage('settled', 'Completed answer', { phase: 'final_answer' })
    for (const messages of [[command], [earlier, command], [settled, command]]) {
      expect(liveActivityState(buildConversationEntries(messages, writing), writing, false)).toEqual({ groupId: '', label: '' })
    }
  })

  it('keeps the public progress label separate from finished tool summaries', () => {
    const live = overlay({ activityLabel: 'Checking the activity disclosure layout' })
    const entries = buildConversationEntries([commandMessage('command'), toolMessage('docs', 'mcp')], live)
    expect(liveActivityState(entries, live, false)).toEqual({
      groupId: '',
      label: 'Checking the activity disclosure layout',
    })
    for (const activityLabel of ['Planning', 'Working']) {
      const progress = overlay({ activityLabel, activityDetails: ['Reviewing keyboard focus'] })
      expect(liveActivityState(entries, progress, false)).toEqual({ groupId: '', label: 'Reviewing keyboard focus' })
    }
  })

  it('leaves the most recent completed command directly accessible before and after a steer', () => {
    const command = commandMessage('command')
    const steer = userMessage('follow-up', 'turn-1', 'Also check the shortcuts')
    for (const messages of [[command], [command, steer, commandMessage('follow-up-command')]]) {
      const entries = buildConversationEntries(messages)
      const last = entries.at(-1)!.groups[0]!
      for (const activityLabel of ['Running command', 'Thinking', 'Working']) {
        const state = liveActivityState(entries, overlay({ activityLabel }), false)
        expect(state).toEqual({ groupId: '', label: 'Thinking' })
        expect(activityGroupNeedsDisclosure(last)).toBe(false)
      }
    }
  })

  it('keeps the actual command live across prompts and drops its stale status on completion', () => {
    const live = overlay({ activityLabel: 'Running command' })
    const prompts = [userMessage('first', 'turn-1', 'Continue'), userMessage('second', 'turn-1', 'Continue')]
    const busy = buildConversationEntries([commandMessage('build', 'turn-1', 'inProgress'), ...prompts], live)
    expect(activityGroupNeedsDisclosure(busy[0]!.groups[0]!)).toBe(false)
    expect(liveActivityState(busy, live, false)).toEqual({ groupId: 'activity:build', label: '' })
    const done = buildConversationEntries([commandMessage('build'), ...prompts], live)
    expect(liveActivityState(done, live, false)).toEqual({ groupId: '', label: 'Thinking' })
    expect(liveActivityState(done, overlay({ activityLabel: 'Verifying test results' }), false))
      .toEqual({ groupId: '', label: 'Verifying test results' })
  })

  it('lets a tool that starts after reasoning own the live header', () => {
    const entries = buildConversationEntries([commandMessage('command', 'turn-1', 'inProgress')])
    // A late reasoning delta must not hide the active operation's summary.
    expect(liveActivityState(entries, overlay({ activityLabel: 'Inspecting the next path' }), false))
      .toEqual({ groupId: 'activity:command', label: '' })
    expect(liveActivityState(entries, overlay({ activityLabel: 'Running command', activityDetails: ['rg -n disclosure src'] }), false))
      .toEqual({ groupId: 'activity:command', label: '' })
  })

  it('keeps reasoning after an older turn separate from that turn’s activity group', () => {
    const entries = buildConversationEntries([commandMessage('old-command', 'old-turn')])
    expect(liveActivityState(entries, overlay({ activityLabel: 'Checking the current turn' }), false))
      .toEqual({ groupId: '', label: 'Checking the current turn' })
  })

  it('shows a separate label only when the live turn has no activity entry yet', () => {
    const live = overlay({ activityLabel: 'Planning' })
    expect(liveActivityState(buildConversationEntries([]), live, false)).toEqual({ groupId: '', label: 'Planning' })
  })

  it('does not revive a completed turn or shimmers while waiting for approval', () => {
    const final = assistantMessage('final', 'Done.', { phase: 'final_answer' })
    expect(liveActivityState(buildConversationEntries([final]), overlay({ activityLabel: 'Thinking' }), false))
      .toEqual({ groupId: '', label: '' })
    expect(liveActivityState(buildConversationEntries([]), overlay({ activityLabel: 'Thinking', errorText: 'Interrupted' }), false))
      .toEqual({ groupId: '', label: '' })
    expect(liveActivityState(buildConversationEntries([]), overlay({ activityLabel: 'Thinking' }), true))
      .toEqual({ groupId: '', label: '' })
  })
})

describe('publicReasoningSummary', () => {
  it('strips markdown presentation without exposing private reasoning text', () => {
    expect(publicReasoningSummary('**Checking grouped activity**\n\n- private details')).toBe('Checking grouped activity')
    expect(publicReasoningSummary('```private\nnot shown\n```')).toBe('')
  })
})
