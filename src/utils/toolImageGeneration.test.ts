import { describe, expect, it } from 'vitest'
import { isImageGenerationTool, readToolImageGeneration } from './toolImageGeneration'

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
const jpg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w=='
const gif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
const webp = 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IC4AAAAwAQCdASoBAAEAAQAcJaQAA3AA/vuUAAA='
const mcp = { type: 'mcpToolCall', server: 'studio', tool: 'generate_image', status: 'completed' }

describe('tool image generation parsing', () => {
  it('recognizes only the explicit image generation tool identities', () => {
    expect(isImageGenerationTool({ type: 'dynamicToolCall', namespace: 'image_gen', tool: 'imagegen' })).toBe(true)
    expect(isImageGenerationTool({ type: 'functionCallOutput', name: 'generate_image' })).toBe(true)
    expect(isImageGenerationTool({ type: 'mcpToolCall', server: 'image_generation', tool: 'imagegen' })).toBe(true)
    expect(isImageGenerationTool({ type: 'dynamicToolCall', namespace: 'browser', tool: 'screenshot' })).toBe(false)
    expect(isImageGenerationTool({ type: 'mcpToolCall', server: 'filesystem', tool: 'read' })).toBe(false)
    expect(isImageGenerationTool({ type: 'dynamicToolCall', namespace: 'browser', tool: 'imagegen' })).toBe(false)
    expect(readToolImageGeneration({ ...mcp, tool: 'view_image', generatedImageUrls: [png] })).toBeNull()
    expect(readToolImageGeneration({ ...mcp, tool: 'generate_image_preview', generatedImageUrls: [png] })).toBeNull()
    expect(readToolImageGeneration({ type: 'agentMessage', tool: 'generate_image', text: png })).toBeNull()
  })

  it('extracts dynamic tool text and data/url images after completion', () => {
    expect(readToolImageGeneration({
      type: 'dynamicToolCall', namespace: 'image_gen', tool: 'imagegen', status: 'completed',
      contentItems: [
        { type: 'inputText', text: 'a red square' },
        { type: 'inputImage', imageUrl: png },
        { type: 'inputImage', imageUrl: 'https://images.example.test/red.png' },
        { type: 'inputImage', imageUrl: 'not-base64' },
      ],
    })).toEqual({ status: 'completed', images: [png, 'https://images.example.test/red.png'], text: 'a red square' })
  })

  it('keeps function output text and rejects file ids and bare base64', () => {
    expect(readToolImageGeneration({
      type: 'functionCallOutput', namespace: null, name: 'generate_image', output: [
        { type: 'input_text', text: 'caption' },
        { type: 'input_image', image_url: jpg },
        { type: 'input_image', file_id: 'file-123' },
        { type: 'input_image', image_url: 'iVBORw0KGgoAAAANSUhEUgAAAAE=' },
      ],
    })).toEqual({ status: 'completed', images: [jpg], text: 'caption' })
  })

  it('preserves MCP result order and typed captions without peeking at hidden output or private metadata', () => {
    expect(readToolImageGeneration({
      ...mcp,
      result: { content: [
        { type: 'image', data: webp.split(',')[1], mimeType: 'image/webp' },
        { type: 'text', text: 'first' },
        { type: 'image', data: gif.split(',')[1].replace('lh', 'lh\r\n'), mimeType: 'image/gif' },
        { type: 'text', text: 'second' },
        { type: 'image', data: png.split(',')[1], mimeType: 'image/png', hidden: true },
        { type: 'reasoning', text: 'private' },
      ], _meta: { url: jpg } },
    })).toEqual({ status: 'completed', images: [webp, gif], text: 'first\nsecond' })
  })

  it('preserves error messages while suppressing any preview on failure', () => {
    expect(readToolImageGeneration({
      type: 'mcpToolCall', server: 'image_generation', tool: 'image_generation', status: 'failed',
      error: { message: 'provider unavailable' },
      result: { content: [{ type: 'image', data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', mimeType: 'image/gif' }, { type: 'text', text: 'retry later' }] },
    })).toEqual({ status: 'failed', images: [], text: 'retry later\nprovider unavailable' })
  })

  it('lets terminal errors and cancellation override apparent success', () => {
    const content = [{ type: 'image', data: gif.split(',')[1], mimeType: 'image/gif' }]
    expect(readToolImageGeneration({ ...mcp, result: { content, isError: true } })).toEqual({ status: 'failed', images: [], text: '' })
    expect(readToolImageGeneration({ ...mcp, status: 'cancelled', result: { content } })).toEqual({ status: 'interrupted', images: [], text: '' })
    expect(readToolImageGeneration({
      type: 'dynamicToolCall', namespace: 'image_gen', tool: 'imagegen', status: 'completed', success: false,
      contentItems: [{ type: 'inputImage', imageUrl: png }, { type: 'inputText', text: 'limit reached' }],
    })).toEqual({ status: 'failed', images: [], text: 'limit reached' })
  })

  it('does not expose image previews while running and handles generatedImageUrls on completion', () => {
    expect(readToolImageGeneration({
      type: 'dynamicToolCall', namespace: 'image_gen', tool: 'imagegen', status: 'in_progress',
      generatedImageUrls: [png], contentItems: [{ type: 'inputText', text: 'working' }],
    })).toEqual({ status: 'inProgress', images: [], text: 'working' })
    const local = '/codex-local-image?path=%2Ftmp%2Fcodes-inline-media%2Fgenerated-image-1.png'
    expect(readToolImageGeneration({
      type: 'dynamicToolCall', namespace: 'image_gen', tool: 'imagegen', status: 'completed',
      generatedImageUrls: [local, local], contentItems: [{ type: 'inputText', text: 'done' }, { type: 'inputImage', imageUrl: png }],
    })).toEqual({ status: 'completed', images: [local], text: 'done' })
  })

  it('does not turn invalid media or plain text into tool image previews', () => {
    const invalid = [
      '/tmp/foreign.png', 'file:///image.jpg', 'http://host/img', 'https://', 'https://bad host', 'javascript:alert(1)',
      gif.replace('image/gif', 'image/png'), png + '=', 'data:image/png;base64,YWJjZGVmZ2hpamts',
      'data:image/svg+xml;base64,' + png.split(',')[1], 'data:image/png;base64,malformed',
    ]
    expect(readToolImageGeneration({
      type: 'functionCallOutput', namespace: 'image_gen', name: 'imagegen', output: [
        ...invalid.map(image_url => ({ type: 'input_image', image_url })),
        { type: 'input_image', file_id: 'file-only' },
        { type: 'inputImage', image_url: png },
        { type: 'input_text', text: 'https://example.test/caption' },
      ],
    })).toEqual({ status: 'completed', images: [], text: 'https://example.test/caption' })
  })

  it('keeps captions without printing encoded images placed in text fields', () => {
    expect(readToolImageGeneration({
      type: 'functionCallOutput', name: 'generate_image', output: [
        { type: 'input_text', text: png },
        { type: 'input_text', text: 'Read the generated file.' },
        { type: 'input_text', text: gif.split(',')[1] },
      ],
    })).toEqual({ status: 'completed', images: [], text: 'Read the generated file.' })
  })

  it('supports GIF data URLs and never parses arbitrary status text as an image', () => {
    expect(readToolImageGeneration({
      type: 'functionCallOutput', name: 'image_generation', output: [{ type: 'input_image', image_url: gif }],
    })).toEqual({ status: 'completed', images: [gif], text: '' })
    expect(readToolImageGeneration({
      type: 'functionCallOutput', name: 'image_generation', output: 'quota exceeded',
    })).toEqual({ status: 'completed', images: [], text: 'quota exceeded' })
  })
})
