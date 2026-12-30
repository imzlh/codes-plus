import { describe, expect, it } from 'vitest'
import { computed, reactive } from 'vue'
import type { UiMessage } from '../../types/codex'
import { transcriptItemKey } from '../../utils/turnActivity'
import {
  buildCopyableMessageContent,
  buildCopyableMessageContentByAnchorId,
  buildCopyableResponseContentByAnchorId,
  buildForkableTurnIndexByAnchorId,
  copyableMessageKeys,
} from './threadMessageActions'

function message(options: Partial<UiMessage> = {}): UiMessage {
  return {
    id: 'message-1',
    role: 'assistant',
    text: '',
    ...options,
  }
}

function actionKey(options: Partial<UiMessage> = {}): string {
  return transcriptItemKey(message(options))
}

describe('thread message action utilities', () => {
  it('moves the copy action when a late attachment makes an empty reply copyable', () => {
    const messages = reactive([
      message({ id: 'user', role: 'user', turnId: 'a', text: '  ', images: ['/image.png'] }),
      message({ id: 'answer', turnId: 'a', text: 'First' }),
      message({ id: 'final', turnId: 'a', text: ' ', images: [] }),
      message({ id: 'answer', turnId: 'b', messageType: 'plan', plan: { steps: [{ step: 'Test', status: 'pending' }] } }),
    ])
    const keys = computed(() => copyableMessageKeys(messages, row => row.role === 'assistant'))
    const [user, first, last, plan] = messages.map(transcriptItemKey)
    expect(keys.value).toEqual(new Set([first, plan]))
    messages[2].images!.push('/late.png')
    messages[0].text = 'New prompt'
    expect(keys.value).toEqual(new Set([user, last, plan]))
    messages[2].images!.pop()
    expect(keys.value).toEqual(new Set([user, first, plan]))
  })

  it('builds copyable text from plain text, plan fallback, files, and images', () => {
    expect(buildCopyableMessageContent(message({
      text: '  Hello  ',
      fileAttachments: [
        { label: 'empty', path: ' ' },
        { label: 'app', path: ' src/App.vue ' },
      ],
      images: [' ', 'file:///tmp/image.png'],
    }))).toBe([
      'Hello',
      '',
      'Files:',
      'src/App.vue',
      '',
      'Images:',
      'file:///tmp/image.png',
    ].join('\n'))

    expect(buildCopyableMessageContent(message({
      messageType: 'plan',
      plan: {
        explanation: 'Need a plan',
        steps: [{ step: 'Verify', status: 'pending' }],
      },
    }))).toBe('Plan\nNeed a plan\n\n- [ ] Verify')
  })

  it('groups assistant response copy text by turn and anchors it to the latest response part', () => {
    const messages = [
      message({ id: 'a1', text: 'First', turnIndex: 0 }),
      message({ id: 'a2', text: 'Second', turnIndex: 0 }),
      message({ id: 'worked', text: 'Hidden', turnIndex: 0, messageType: 'worked' }),
      message({ id: 'solo', text: 'Solo' }),
      message({ id: 'empty', text: '  ', turnIndex: 1 }),
    ]

    const byAnchor = buildCopyableResponseContentByAnchorId(
      messages,
      (candidate) => candidate.role === 'assistant' && candidate.messageType !== 'worked',
      {
        [actionKey({ id: 'a2', turnIndex: 0 })]: 'Modified files:\n- Edited: src/App.vue',
        missing: 'Detached file change',
      },
    )

    expect(byAnchor).toEqual({
      [actionKey({ id: 'a2', turnIndex: 0 })]: 'First\n\nSecond\n\nModified files:\n- Edited: src/App.vue',
      [actionKey({ id: 'solo' })]: 'Solo',
      missing: 'Detached file change',
    })
  })

  it('copies only the plain text of user messages, excluding attachments', () => {
    const messages = [
      message({ id: 'assistant-anchor', text: 'Assistant answer' }),
      message({
        id: 'user-1',
        role: 'user',
        text: '  User prompt  ',
        fileAttachments: [{ label: 'readme', path: 'README.md' }],
        images: ['file:///tmp/image.png'],
      }),
    ]

    expect(buildCopyableMessageContentByAnchorId(messages, {
      [actionKey({ id: 'assistant-anchor' })]: 'Assistant answer',
    })).toEqual({
      [actionKey({ id: 'assistant-anchor' })]: 'Assistant answer',
      [actionKey({ id: 'user-1' })]: 'User prompt',
    })
  })

  it('anchors forkable turns to the latest visible assistant response in each turn', () => {
    const messages = [
      message({ id: 'a1', text: 'First', turnIndex: 0 }),
      message({ id: 'a2', text: 'Second', turnIndex: 0 }),
      message({ id: 'hidden', text: 'Hidden', turnIndex: 1, messageType: 'worked' }),
      message({ id: 'a3', text: 'Third', turnIndex: 2 }),
      message({ id: 'no-turn', text: 'No turn index' }),
    ]

    expect(buildForkableTurnIndexByAnchorId(
      messages,
      (candidate) => candidate.role === 'assistant' && candidate.messageType !== 'worked',
    )).toEqual({
      [actionKey({ id: 'a2', turnIndex: 0 })]: 0,
      [actionKey({ id: 'a3', turnIndex: 2 })]: 2,
    })
  })

  it('keeps copy and fork anchors separate when later turns reuse an assistant item id', () => {
    const messages = [
      message({ id: 'reused', turnId: 'turn-a', turnIndex: 4, text: 'Earlier answer' }),
      message({ id: 'reused', turnId: 'turn-b', turnIndex: 9, text: 'Current answer' }),
    ]
    const firstKey = actionKey({ id: 'reused', turnId: 'turn-a', turnIndex: 4 })
    const secondKey = actionKey({ id: 'reused', turnId: 'turn-b', turnIndex: 9 })

    expect(firstKey).not.toBe(secondKey)
    expect(buildCopyableResponseContentByAnchorId(messages, () => true)).toEqual({
      [firstKey]: 'Earlier answer',
      [secondKey]: 'Current answer',
    })
    expect(buildForkableTurnIndexByAnchorId(messages, () => true)).toEqual({
      [firstKey]: 4,
      [secondKey]: 9,
    })
  })

  it('groups response parts by turn identity even when a page changes absolute indices', () => {
    const messages = [
      message({ id: 'part-a', turnId: 'turn-a', turnIndex: 4, text: 'First part' }),
      message({ id: 'part-b', turnId: 'turn-a', turnIndex: 6, text: 'Last part' }),
      message({ id: 'part-b', turnId: 'turn-b', turnIndex: 6, text: 'Another turn' }),
    ]
    expect(buildCopyableResponseContentByAnchorId(messages, () => true)).toEqual({
      [actionKey({ id: 'part-b', turnId: 'turn-a' })]: 'First part\n\nLast part',
      [actionKey({ id: 'part-b', turnId: 'turn-b' })]: 'Another turn',
    })
    expect(buildForkableTurnIndexByAnchorId(messages, () => true)).toEqual({
      [actionKey({ id: 'part-b', turnId: 'turn-a' })]: 6,
      [actionKey({ id: 'part-b', turnId: 'turn-b' })]: 6,
    })
  })

  it('keeps repeated user ids and per-turn file summaries attached to the selected response', () => {
    const messages = [
      message({ id: 'user', role: 'user', turnId: 'turn-a', text: 'Earlier question' }),
      message({ id: 'answer', turnId: 'turn-a', turnIndex: 4, text: 'Earlier answer' }),
      message({ id: 'user', role: 'user', turnId: 'turn-b', text: 'Current question' }),
      message({ id: 'answer', turnId: 'turn-b', turnIndex: 9, text: 'Current answer' }),
    ]
    const responseContent = buildCopyableResponseContentByAnchorId(messages, candidate => candidate.role === 'assistant', {
      [actionKey({ id: 'answer', turnId: 'turn-a' })]: 'Modified files: first.txt',
      [actionKey({ id: 'answer', turnId: 'turn-b' })]: 'Modified files: second.txt',
    })
    expect(buildCopyableMessageContentByAnchorId(messages, responseContent)).toEqual({
      [actionKey({ id: 'user', turnId: 'turn-a' })]: 'Earlier question',
      [actionKey({ id: 'answer', turnId: 'turn-a' })]: 'Earlier answer\n\nModified files: first.txt',
      [actionKey({ id: 'user', turnId: 'turn-b' })]: 'Current question',
      [actionKey({ id: 'answer', turnId: 'turn-b' })]: 'Current answer\n\nModified files: second.txt',
    })
  })
})
