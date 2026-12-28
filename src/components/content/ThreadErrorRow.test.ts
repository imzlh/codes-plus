import { describe, expect, it } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { UiTurnError } from '../../types/codex'
import ThreadErrorRow from './ThreadErrorRow.vue'

const upstream = [
  { name: 'provider HTTP 503', message: 'Service temporarily unavailable (HTTP 503, api_error, request id abc123)' },
  { name: 'first token HTTP 504', message: 'no first token in 60s (504: retry your request)' },
  { name: 'blocked HTTP 400', message: 'Request blocked. (HTTP 400, invalid_request_error, request id xyz987)' },
  { name: 'model capacity', message: 'Selected model is at capacity. Please try a different model.' },
  { name: 'context window', message: "Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying." },
] as const

async function render(error: UiTurnError, live: boolean): Promise<string> {
  return renderToString(h(ThreadErrorRow, { error, live }))
}

describe('ThreadErrorRow upstream diagnostics', () => {
  it.each(upstream)('shows the complete $name diagnostic in the terminal transcript', async ({ message }) => {
    const html = await render({ message, additionalDetails: 'request stage: response', willRetry: false }, false)
    expect(html).toContain(message.slice(0, 24))
    expect(html).toContain('request stage: response')
    expect(html).toContain('aria-expanded="true"')
  })

  it.each(upstream)('keeps the retry label and exposes the $name cause beside it', async ({ message }) => {
    const html = await render({
      message, additionalDetails: 'provider diagnostics\nretry-after: 2\nrequest id: safe-123', willRetry: true,
    }, true)
    expect(html).toContain(message.slice(0, 24))
    expect(html).toContain('provider diagnostics')
    // The first diagnostic line is visible; the remaining lines stay behind
    // the official collapsed disclosure until the user opens it.
    expect(html).not.toContain('retry-after: 2')
    expect(html).not.toContain('request id: safe-123')
    expect(html).toContain('aria-expanded="false"')
  })

  it('does not repeat the generic retry copy as an upstream cause', async () => {
    const html = await render({ message: 'Reconnecting 2/5', additionalDetails: 'HTTP 503 upstream', willRetry: true }, true)
    expect((html.match(/Reconnecting/g) ?? [])).toHaveLength(2)
    expect(html).toContain('HTTP 503 upstream')
  })

  it('renders a historical retry attempt as a red raw diagnostic with every detail line visible', async () => {
    const message = 'stream disconnected before completion: Service temporarily unavailable (HTTP 503, api_error, request id abc123)'
    const details = 'provider: OmniAI\nretry-after: 2\nrequest id: abc123'
    const html = await render({ message, additionalDetails: details, willRetry: true }, false)
    expect(html).toContain('turn-error-retry-attempt')
    expect(html).toContain(message)
    expect(html).toContain('provider: OmniAI')
    expect(html).toContain('retry-after: 2')
    expect(html).toContain('request id: abc123')
    expect(html).toContain('aria-expanded="true"')
  })
})
