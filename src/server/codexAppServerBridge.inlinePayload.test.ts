import { existsSync, readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BackendQueueProcessor,
  buildSessionLogRecovery,
  recoverSessionRuntimeState,
  recoverSessionActiveTurnMetadata,
  resolveSessionRuntime,
  mergeSessionSkillInputsIntoTurns,
  sanitizeThreadTurnsInlinePayloads,
} from './codexAppServerBridge'

const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
const pngDataUrl = `data:image/png;base64,${pngBase64}`
const gifBase64 = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
const jpegBase64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2w=='
const webpBase64 = 'UklGRiIAAABXRUJQVlA4IC4AAAAwAQCdASoBAAEAAQAcJaQAA3AA/vuUAAA='

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function localImagePathFromProxyUrl(value: string): string {
  const parsed = new URL(value, 'http://localhost')
  expect(parsed.pathname).toBe('/codex-local-image')
  const imagePath = parsed.searchParams.get('path')
  expect(imagePath).toBeTruthy()
  return imagePath ?? ''
}

describe('thread inline media sanitization', () => {
  it('externalizes inline image data from common thread payload fields', async () => {
    const result = await sanitizeThreadTurnsInlinePayloads('thread/read', {
      thread: {
        turns: [
          {
            id: 'turn-1',
            items: [
              {
                id: 'user-1',
                type: 'userMessage',
                content: [{ type: 'image', url: pngDataUrl }],
                images: [pngDataUrl],
              },
              {
                id: 'generated-1',
                type: 'imageGeneration',
                result: pngBase64,
              },
              {
                id: 'tool-output-1',
                type: 'functionCallOutput',
                result: pngBase64,
              },
            ],
          },
        ],
      },
    }) as {
      thread: {
        turns: Array<{
          items: Array<Record<string, unknown>>
        }>
      }
    }

    const [userMessage, generatedImage, toolOutput] = result.thread.turns[0].items
    const content = userMessage.content as Array<Record<string, unknown>>
    const images = userMessage.images as string[]

    expect(content[0].url).toMatch(/^\/codex-local-image\?path=/)
    expect(images[0]).toMatch(/^\/codex-local-image\?path=/)
    expect(generatedImage.type).toBe('imageView')
    expect(generatedImage.path).toEqual(expect.any(String))
    expect(generatedImage).not.toHaveProperty('result')
    expect(toolOutput.result).toMatch(/^\/codex-local-image\?path=/)

    expect(existsSync(localImagePathFromProxyUrl(content[0].url as string))).toBe(true)
    expect(existsSync(localImagePathFromProxyUrl(images[0]))).toBe(true)
    expect(existsSync(generatedImage.path as string)).toBe(true)
    expect(existsSync(localImagePathFromProxyUrl(toolOutput.result as string))).toBe(true)
  })

  it('returns one generated image path without resending any inline aliases or mutating the source', async () => {
    const source = Object.freeze({
      type: 'imageGeneration', id: 'generated-mixed', status: 'completed', revisedPrompt: 'a dot',
      result: pngBase64, b64_json: pngBase64, image: pngDataUrl, image_url: pngDataUrl, url: 'https://example.test/art.png',
    })
    const payload = { thread: { turns: [{ id: 'turn-1', items: [source] }] } }
    const result = await sanitizeThreadTurnsInlinePayloads('thread/read', payload) as {
      thread: { turns: { items: { path: string; image_url: string }[] }[] }
    }
    const [image] = result.thread.turns[0].items
    expect(image).toEqual({
      type: 'imageView', id: source.id, status: source.status, revisedPrompt: source.revisedPrompt,
      generatedImage: true, path: expect.any(String), image_url: expect.any(String), url: source.url,
    })
    expect(localImagePathFromProxyUrl(image.image_url)).toBe(image.path)
    expect(readFileSync(image.path).toString('base64')).toBe(pngBase64)
    expect(JSON.stringify(result)).not.toContain(pngBase64)
    expect(source.result).toBe(pngBase64)
  })

  it('keeps non-image fields and distinct media when a generated image includes an inline URL', async () => {
    const source = {
      type: 'image_generation', id: 'generated-url', result: 'completed', image: { width: 1 },
      b64_json: pngBase64, url: 'data:image/gif;base64,' + gifBase64,
    }
    const payload = { thread: { turns: [{ id: 'turn-1', items: [source] }] } }
    const result = await sanitizeThreadTurnsInlinePayloads('thread/read', payload) as {
      thread: { turns: { items: { path: string; url: string }[] }[] }
    }
    const [image] = result.thread.turns[0].items
    expect(image).toMatchObject({ type: 'imageView', generatedImage: true, result: source.result, image: source.image })
    expect(readFileSync(image.path).toString('base64')).toBe(pngBase64)
    expect(readFileSync(localImagePathFromProxyUrl(image.url)).toString('base64')).toBe(gifBase64)
    expect(JSON.stringify(result)).not.toContain(pngBase64)
    expect(JSON.stringify(result)).not.toContain(gifBase64)
  })

  it('preserves the original generated image if local storage is unavailable', async () => {
    const source = { id: 'failed-save', type: 'imageGeneration', result: pngBase64 }
    const payload = { thread: { turns: [{ id: 'turn-1', items: [source] }] } }
    vi.stubEnv('TMPDIR', import.meta.filename)
    try {
      expect(await sanitizeThreadTurnsInlinePayloads('thread/read', payload)).toBe(payload)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('leaves non-image result strings untouched', async () => {
    const textResult = 'a'.repeat(128)
    const result = await sanitizeThreadTurnsInlinePayloads('thread/read', {
      thread: {
        turns: [
          {
            id: 'turn-1',
            items: [
              {
                id: 'tool-output-1',
                type: 'functionCallOutput',
                result: textResult,
              },
            ],
          },
        ],
      },
    }) as {
      thread: {
        turns: Array<{
          items: Array<{ result: string }>
        }>
      }
    }

    expect(result.thread.turns[0].items[0].result).toBe(textResult)
  })

  it('leaves non-image data URLs untouched in image-like fields', async () => {
    const dataUrl = 'data:text/plain;base64,aGVsbG8='
    const result = await sanitizeThreadTurnsInlinePayloads('thread/read', {
      thread: {
        turns: [
          {
            id: 'turn-1',
            items: [
              {
                id: 'tool-output-1',
                type: 'functionCallOutput',
                result: dataUrl,
              },
            ],
          },
        ],
      },
    }) as {
      thread: {
        turns: Array<{
          items: Array<{ result: string }>
        }>
      }
    }

    expect(result.thread.turns[0].items[0].result).toBe(dataUrl)
  })

  it('externalizes supported bare base64 image signatures with matching extensions', async () => {
    const result = await sanitizeThreadTurnsInlinePayloads('thread/read', {
      thread: {
        turns: [
          {
            id: 'turn-1',
            items: [
              {
                id: 'tool-output-1',
                type: 'functionCallOutput',
                images: [jpegBase64, webpBase64, gifBase64],
              },
            ],
          },
        ],
      },
    }) as {
      thread: {
        turns: Array<{
          items: Array<{ images: string[] }>
        }>
      }
    }

    const images = result.thread.turns[0].items[0].images
    expect(images).toHaveLength(3)
    expect(images.every((image) => image.startsWith('/codex-local-image?path='))).toBe(true)

    const [jpegPath, webpPath, gifPath] = images.map(localImagePathFromProxyUrl)
    expect(jpegPath.endsWith('.jpg')).toBe(true)
    expect(webpPath.endsWith('.webp')).toBe(true)
    expect(gifPath.endsWith('.gif')).toBe(true)
    expect(existsSync(jpegPath)).toBe(true)
    expect(existsSync(webpPath)).toBe(true)
    expect(existsSync(gifPath)).toBe(true)
  })

  it('externalizes nested replacement history image URLs', async () => {
    const result = await sanitizeThreadTurnsInlinePayloads('thread/read', {
      thread: {
        turns: [
          {
            id: 'turn-1',
            items: [
              {
                id: 'message-1',
                type: 'message',
                replacement_history: [
                  {
                    content: [
                      {
                        type: 'image',
                        image_url: pngDataUrl,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    }) as {
      thread: {
        turns: Array<{
          items: Array<{
            replacement_history: Array<{
              content: Array<{ image_url: string }>
            }>
          }>
        }>
      }
    }

    const imageUrl = result.thread.turns[0].items[0].replacement_history[0].content[0].image_url
    expect(imageUrl).toMatch(/^\/codex-local-image\?path=/)
    expect(existsSync(localImagePathFromProxyUrl(imageUrl))).toBe(true)
  })

  it('does not sanitize inline images for methods without thread turns', async () => {
    const payload = {
      thread: {
        turns: [
          {
            id: 'turn-1',
            items: [
              {
                id: 'tool-output-1',
                type: 'functionCallOutput',
                result: pngBase64,
              },
            ],
          },
        ],
      },
    }

    const result = await sanitizeThreadTurnsInlinePayloads('thread/list', payload)

    expect(result).toBe(payload)
  })
})

describe('thread session skill recovery', () => {
  it('keeps a restart marker after resume only for the exited owner’s last interrupted turn', () => {
    const recovery = buildSessionLogRecovery(JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'lost' } }))
    const owner = { hasExited: (threadId: string, turnId: string) => threadId === 'chat' && turnId === 'lost' }
    const thread = { id: 'chat', status: { type: 'idle' }, turns: [{ id: 'lost', status: 'interrupted' }] }
    const marker = { interruptedByRestartTurnId: 'lost' }
    expect(resolveSessionRuntime({ ...thread, status: { type: 'notLoaded' } }, recovery, owner).patch).toEqual(marker)
    expect(resolveSessionRuntime(thread, recovery, owner).patch).toEqual(marker)
    for (const changes of [
      { id: 'other' }, { turns: [] }, { activeTurnId: 'next' }, { inProgress: true },
      { turns: [{ id: 'lost', status: 'completed' }] }, { turns: [...thread.turns, { id: 'next', status: 'interrupted' }] },
    ]) expect(resolveSessionRuntime({ ...thread, ...changes }, recovery, owner).patch).toBeNull()
    expect(resolveSessionRuntime(thread, recovery, { hasExited: () => false }).patch).toBeNull()
  })

  it('recovers an external active turn from task_started until an explicit terminal event', () => {
    const recovery = buildSessionLogRecovery([
      JSON.stringify({ type: 'event_msg', timestamp: '2026-12-23T12:00:00.000Z', payload: { type: 'task_started', turn_id: 'turn-live', started_at: 1798027200 } }),
      JSON.stringify({ type: 'turn_context', payload: { turn_id: 'turn-live' } }),
    ].join('\n'))
    expect(recoverSessionRuntimeState({ status: { type: 'notLoaded' }, turns: [{ id: 'turn-live', status: 'interrupted' }] }, recovery, Date.parse('2026-12-23T12:01:00.000Z'))).toEqual({
      turnId: 'turn-live',
      startedAtMs: 1798027200000,
    })
    expect(recoverSessionRuntimeState({ status: { type: 'systemError' }, turns: [] }, recovery, Date.parse('2026-12-23T12:01:00.000Z'))).toBeNull()
  })

  it('keeps a TUI turn active while app-server history has not included that turn yet', () => {
    const recovery = buildSessionLogRecovery([
      JSON.stringify({ type: 'event_msg', timestamp: '2026-12-23T12:00:00.000Z', payload: { type: 'task_started', turn_id: 'turn-tui', started_at: 1798027200 } }),
      JSON.stringify({ type: 'turn_context', payload: { turn_id: 'turn-tui', model: 'gpt-5.4', effort: 'persistent' } }),
    ].join('\n'))
    expect(recoverSessionRuntimeState({ status: { type: 'notLoaded' }, turns: [{ id: 'turn-previous', status: 'completed' }] }, recovery, Date.parse('2026-12-23T12:01:00.000Z'))).toEqual({
      turnId: 'turn-tui',
      startedAtMs: 1798027200000,
    })
    expect(recoverSessionActiveTurnMetadata({ status: { type: 'notLoaded' }, turns: [] }, recovery, { turnId: 'turn-tui', startedAtMs: 1798027200000 })).toEqual({
      turnId: 'turn-tui',
      reasoningEffort: 'persistent',
      startedAtMs: 1798027200000,
    })
  })

  it('does not reuse a different turn context effort for the active turn', () => {
    const recovery = buildSessionLogRecovery(
      JSON.stringify({ type: 'turn_context', payload: { turn_id: 'turn-previous', model: 'gpt-5.4', effort: 'persistent' } }),
    )
    expect(recoverSessionActiveTurnMetadata({
      status: { type: 'active' }, activeTurnId: 'turn-current', reasoningEffort: 'high',
      turns: [{ id: 'turn-current', status: 'inProgress', startedAt: '2026-12-23T12:00:00.000Z' }],
    }, recovery)).toEqual({
      turnId: 'turn-current', reasoningEffort: 'high', startedAtMs: Date.parse('2026-12-23T12:00:00.000Z'),
    })
    expect(recoverSessionActiveTurnMetadata({ status: { type: 'idle' }, turns: [] }, recovery)).toBeNull()
    expect(recoverSessionActiveTurnMetadata({
      status: { type: 'active' }, activeTurnId: 'turn-current', reasoningEffort: 'persistent',
      turns: [{ id: 'turn-current', status: 'inProgress', effort: 'low' }],
    }, recovery)?.reasoningEffort).toBe('low')
  })

  it('keeps an explicitly different active turn authoritative over an incomplete rollout', () => {
    const recovery = buildSessionLogRecovery(
      JSON.stringify({ type: 'event_msg', timestamp: '2026-12-23T12:00:00.000Z', payload: { type: 'task_started', turn_id: 'turn-rollout' } }),
    )
    expect(recoverSessionRuntimeState({
      status: { type: 'active' }, activeTurnId: 'turn-current', turns: [{ id: 'turn-current', status: 'inProgress' }],
    }, recovery, Date.parse('2026-12-23T12:01:00.000Z'))).toBeNull()
    expect(recoverSessionRuntimeState({
      status: { type: 'active' }, activeTurnId: 'turn-current', turns: [],
    }, recovery, Date.parse('2026-12-23T12:01:00.000Z'))).toBeNull()
  })

  it('does not revive a task after task_complete or turn_aborted', () => {
    const recovery = buildSessionLogRecovery([
      JSON.stringify({ type: 'event_msg', timestamp: '2026-12-23T12:00:00.000Z', payload: { type: 'task_started', turn_id: 'turn-done', started_at: 1798027200 } }),
      JSON.stringify({ type: 'event_msg', timestamp: '2026-12-23T12:00:03.000Z', payload: { type: 'task_complete', turn_id: 'turn-done', completed_at: 1798027203 } }),
    ].join('\n'))
    expect(recoverSessionRuntimeState({ status: { type: 'notLoaded' }, turns: [{ id: 'turn-done', status: 'interrupted' }] }, recovery, Date.parse('2026-12-23T12:01:00.000Z'))).toBeNull()
  })

  it('does not infer active state from a stale task or a different turn', () => {
    const recovery = buildSessionLogRecovery(
      JSON.stringify({ type: 'event_msg', timestamp: '2026-12-20T12:00:00.000Z', payload: { type: 'task_started', turn_id: 'turn-old', started_at: 1797768000 } }),
    )
    expect(recoverSessionRuntimeState({ status: { type: 'notLoaded' }, turns: [{ id: 'turn-new', status: 'interrupted' }] }, recovery, Date.parse('2026-12-23T12:01:00.000Z'))).toBeNull()
  })

  it('does not override an explicit terminal turn with an incomplete log marker', () => {
    const recovery = buildSessionLogRecovery(
      JSON.stringify({ type: 'event_msg', timestamp: '2026-12-23T12:00:00.000Z', payload: { type: 'task_started', turn_id: 'turn-terminal', started_at: 1798027200 } }),
    )
    expect(recoverSessionRuntimeState({ status: { type: 'notLoaded' }, turns: [{ id: 'turn-terminal', status: 'interrupted', completedAt: '2026-12-23T12:00:03.000Z' }] }, recovery, Date.parse('2026-12-23T12:01:00.000Z'))).toBeNull()
  })

  it('recovers the last turn context effort in one rollout pass', () => {
    const recovery = buildSessionLogRecovery([
      JSON.stringify({ type: 'turn_context', payload: { turn_id: 'turn-1', model: 'model-a', effort: 'low' } }),
      JSON.stringify({ type: 'turn_context', payload: { turn_id: 'turn-2', model: 'model-b', effort: 'max' } }),
    ].join('\n'))

    expect(recovery.lastTurnContext).toEqual({ turnId: 'turn-2', model: 'model-b', effort: 'max' })
  })

  it('adds selected skill inputs from session JSONL to matching user messages', () => {
    const turns = [{
      id: 'turn-1',
      items: [{
        id: 'item-1',
        type: 'userMessage',
        content: [{ type: 'text', text: 'use a skill', text_elements: [] }],
      }],
    }]
    const sessionLog = [
      JSON.stringify({ type: 'turn_context', payload: { turn_id: 'turn-1' } }),
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'use a skill' }],
        },
      }),
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{
            type: 'input_text',
            text: '<skill>\n<name>browser-use:browser</name>\n<path>/Users/igor/.codex/plugins/browser/SKILL.md</path>\n---\n# Browser\n</skill>',
          }],
        },
      }),
    ].join('\n')

    const merged = mergeSessionSkillInputsIntoTurns(turns, sessionLog) as typeof turns
    expect(merged[0].items[0].content).toEqual([
      { type: 'text', text: 'use a skill', text_elements: [] },
      { type: 'skill', name: 'browser-use:browser', path: '/Users/igor/.codex/plugins/browser/SKILL.md' },
    ])
  })

  it('does not duplicate skill inputs that are already present', () => {
    const turns = [{
      id: 'turn-1',
      items: [{
        id: 'item-1',
        type: 'userMessage',
        content: [
          { type: 'text', text: 'use a skill', text_elements: [] },
          { type: 'skill', name: 'browser-use:browser', path: '/Users/igor/.codex/plugins/browser/SKILL.md' },
        ],
      }],
    }]
    const sessionLog = [
      JSON.stringify({ type: 'turn_context', payload: { turn_id: 'turn-1' } }),
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{
            type: 'input_text',
            text: '<skill>\n<name>browser-use:browser</name>\n<path>/Users/igor/.codex/plugins/browser/SKILL.md</path>\n</skill>',
          }],
        },
      }),
    ].join('\n')

    expect(mergeSessionSkillInputsIntoTurns(turns, sessionLog)).toBe(turns)
  })

  it('adds selected skill inputs to the last user message in a multi-message turn', () => {
    const turns = [{
      id: 'turn-1',
      items: [
        {
          id: 'item-1',
          type: 'userMessage',
          content: [{ type: 'text', text: 'first message', text_elements: [] }],
        },
        {
          id: 'item-2',
          type: 'agentMessage',
          content: [{ type: 'text', text: 'assistant reply', text_elements: [] }],
        },
        {
          id: 'item-3',
          type: 'userMessage',
          content: [{ type: 'text', text: 'second message', text_elements: [] }],
        },
      ],
    }]
    const sessionLog = [
      JSON.stringify({ type: 'turn_context', payload: { turn_id: 'turn-1' } }),
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{
            type: 'input_text',
            text: '<skill>\n<name>browser-use:browser</name>\n<path>/Users/igor/.codex/plugins/browser/SKILL.md</path>\n</skill>',
          }],
        },
      }),
    ].join('\n')

    const merged = mergeSessionSkillInputsIntoTurns(turns, sessionLog) as typeof turns
    expect(merged[0].items[0].content).toEqual([{ type: 'text', text: 'first message', text_elements: [] }])
    expect(merged[0].items[2].content).toEqual([
      { type: 'text', text: 'second message', text_elements: [] },
      { type: 'skill', name: 'browser-use:browser', path: '/Users/igor/.codex/plugins/browser/SKILL.md' },
    ])
  })
})

describe('backend queue scheduling', () => {
  it('reschedules a pending drain when a run-now request needs an earlier drain', async ({ onTestFinished }) => {
    vi.useFakeTimers()
    // Startup recovery reads the user's saved queues and schedules unrelated drains.
    vi.spyOn(BackendQueueProcessor.prototype, 'scheduleAllQueuedThreads').mockResolvedValue(undefined)
    const processor = new BackendQueueProcessor({
      onNotification: () => () => undefined,
    } as never)
    onTestFinished(() => processor.dispose())
    const processThreadQueue = vi.spyOn(processor, 'processThreadQueue').mockResolvedValue(undefined)

    processor.scheduleThreadQueueDrain('thread-1', 5000)
    processor.scheduleThreadQueueDrain('thread-1', 0)

    await vi.advanceTimersByTimeAsync(0)
    expect(processThreadQueue).toHaveBeenCalledTimes(1)
    expect(processThreadQueue).toHaveBeenCalledWith('thread-1')

    await vi.advanceTimersByTimeAsync(5000)
    expect(processThreadQueue).toHaveBeenCalledTimes(1)
  })
})
