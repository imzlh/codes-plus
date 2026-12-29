import { describe, expect, it } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { normalizeTurnError } from '../../api/threadErrors'
import { setUiLanguage } from '../../composables/useUiLanguage'
import type { UiTurnError } from '../../types/codex'
import ThreadErrorRow from './ThreadErrorRow.vue'
import { threadErrorDisplay } from './threadErrorPresentation'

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
  it('localizes the historical model-switching feature rejection and keeps its raw RPC detail collapsed', async ({ onTestFinished }) => {
    const message = 'turn settings updates require the step_model_switching feature'
    const error = { turnId: 'turn-1', message, willRetry: false }
    expect(await render(error, false)).toContain('This turn can’t change model settings')
    onTestFinished(() => setUiLanguage('auto'))
    setUiLanguage('zh-CN')
    const html = await render(error, false)
    expect(html).toContain('本轮无法更改模型设置')
    expect(html).not.toContain(message)
    expect(html).toContain('aria-expanded="false"')
    expect(threadErrorDisplay(error, false).details).toBe(message)
  })

  it('collapses the Codex 429 deadline and earlier diagnostics under one localized heading', async ({ onTestFinished }) => {
    const message = 'exceeded retry limit, last status: 429 Too Many Requests. Try again at 2026-12-29 02:45:51 UTC.'
    const previousAttempts = ['HTTP 503\nrequest id: previous', 'HTTP 429\nrequest id: retry']
    const additionalDetails = 'request id: last'
    const error = { message, previousAttempts, additionalDetails, willRetry: false, codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } } }
    expect(await render(error, false)).toContain('Too many requests. Try again later.')
    onTestFinished(() => setUiLanguage('auto'))
    setUiLanguage('zh-CN')
    const html = await render(error, false)
    expect(html).toContain('请求过于频繁，请稍后重试。')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('exceeded retry limit')
    expect(html).not.toContain('previous')
    expect(threadErrorDisplay(error, false).details).toEqual([...previousAttempts, message + '\n' + additionalDetails])
    expect(threadErrorDisplay({ message: 'Upstream refused', willRetry: false, codexErrorInfo: error.codexErrorInfo }, false).details)
      .toBe('Upstream refused\nHTTP 429')
  })

  it('keeps repeated attempts distinct and omits countdown copy from the diagnostic list', () => {
    const previousAttempts = ['Busy\nHTTP 429', 'Busy\nHTTP 429']
    const pending = { message: 'Retrying goal · 3/3', willRetry: true, additionalDetails: 'Network timeout', previousAttempts }
    expect(threadErrorDisplay(pending, true).details).toEqual([...previousAttempts, 'Network timeout'])
  })

  it('retains the last failure even when the heading is already the provider message', () => {
    const error = { message: 'Gateway unavailable', willRetry: false, previousAttempts: ['HTTP 429'],
      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } } }
    expect(threadErrorDisplay(error, false)).toEqual({ key: error.message, suffix: '',
      details: ['HTTP 429', 'Gateway unavailable\nHTTP 503'] })
    expect(threadErrorDisplay({ ...error, additionalDetails: 'HTTP 503\nrequest id: last' }, false).details)
      .toEqual(['HTTP 429', 'Gateway unavailable\nHTTP 503\nrequest id: last'])
    expect(threadErrorDisplay({ ...error, codexErrorInfo: undefined }, false).details)
      .toEqual(['HTTP 429', 'Gateway unavailable'])
  })

  it.each([
    { message: 'HTTP 429', codexErrorInfo: 'usageLimitExceeded' },
    { message: 'Too many requests', additionalDetails: 'insufficient_quota', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } } },
    { message: 'Request failed', additionalDetails: 'Earlier attempt: HTTP 429' },
  ])('preserves a hard limit or an unrelated failure: $message', value => {
    expect(threadErrorDisplay({ ...value, willRetry: false }, false).key).toBe(value.message)
  })

  it.each(['httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts'])(
    'renders an HTTP status supplied only in %s beside the failure', async key => {
      const html = await render({ message: 'Stream closed', willRetry: false, codexErrorInfo: { [key]: { httpStatusCode: 503 } } }, false)
      expect(html).toContain('Stream closed (HTTP 503)')
    },
  )

  it('uses one collapsed reconnect heading and preserves the HTTP status in its details', async () => {
    const error = { message: 'Reconnecting 2/5', willRetry: true, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } } }
    const html = await render(error, true)
    expect(html).toContain('Server is busy, reconnecting 2/5')
    expect(html).not.toContain('HTTP 429')
    expect(html).toContain('aria-expanded="false"')
    expect(threadErrorDisplay(error, true).details).toBe('HTTP 429')
    const details = JSON.stringify({ error: { message: 'Busy', type: 'api_error', request_id: 'req-123' }, trace: 'private trace' })
    const normalized = normalizeTurnError({ ...error, additionalDetails: details })!
    const live = await render(normalized, true)
    expect(live).not.toContain('req-123')
    expect(threadErrorDisplay(normalized, true).details).toBe('Busy\napi_error, request id req-123\nHTTP 429')
    expect(live).not.toContain('private trace')
  })

  it.each([
    ['HTTP 503, provider failed', '', 503],
    ['no first token in 60s (504: retry your request)', '', 504],
    ['Provider failed', 'status: 400', 400],
  ] as const)('does not repeat the HTTP status for %s', async (message, additionalDetails, httpStatusCode) => {
    const error = { message, additionalDetails, willRetry: true, codexErrorInfo: { httpConnectionFailed: { httpStatusCode } } }
    const html = await render(error, false)
    expect((html + threadErrorDisplay(error, false).details).split(String(httpStatusCode))).toHaveLength(2)
  })

  it.each([null, '503', 503.2, -1, 65535, 600, 99])('ignores invalid HTTP statuses (%s) and unrelated fields', async httpStatusCode => {
    const codexErrorInfo = { responseStreamConnectionFailed: { httpStatusCode, internal: 'private-provider-trace' } }
    const html = await render({ message: 'Request failed', willRetry: false, codexErrorInfo }, false)
    expect(html).not.toContain('HTTP')
    expect(html).not.toContain('private-provider-trace')
  })

  it.each(upstream)('shows the $name failure in a neutral alert with a details disclosure', async ({ message }) => {
    const html = await render({ message, additionalDetails: 'request stage: response', willRetry: false }, false)
    expect(html).toContain(message.slice(0, 24))
    expect(html).toContain('system-error-icon')
    expect(html).not.toContain('request stage: response')
    expect(html).toContain('aria-expanded="false"')
  })

  it.each(upstream)('keeps the $name retry heading compact until opened', async ({ message }) => {
    const html = await render({
      message, additionalDetails: 'provider diagnostics\nretry-after: 2\nrequest id: safe-123', willRetry: true,
    }, true)
    expect(html).toContain(message.slice(0, 24))
    expect(html).toContain('stream-error-icon')
    expect(html).not.toContain('provider diagnostics')
    expect(html).not.toContain('retry-after: 2')
    expect(html).not.toContain('request id: safe-123')
    expect(html).toContain('aria-expanded="false"')
  })

  it('does not repeat the generic retry copy as an upstream cause', async () => {
    const html = await render({ message: 'Reconnecting 2/5', additionalDetails: 'HTTP 503 upstream', willRetry: true }, true)
    expect((html.match(/Reconnecting/g) ?? [])).toHaveLength(2)
    expect(html).not.toContain('HTTP 503 upstream')
    expect(html).toContain('aria-expanded="false"')
  })

  it('keeps historical retries in the activity style with expandable provider diagnostics', async () => {
    const message = 'stream disconnected before completion: Service temporarily unavailable (HTTP 503, api_error, request id abc123)'
    const details = 'provider: OmniAI\nretry-after: 2\nrequest id: abc123'
    const html = await render({ message, additionalDetails: details, willRetry: true }, false)
    expect(html).toContain('turn-error-retry-attempt')
    expect(html).toContain(message)
    expect(html).not.toContain('system-error-icon')
    expect(html).not.toContain('provider: OmniAI')
    expect(html).toContain('aria-expanded="false"')
    expect(threadErrorDisplay({ message, additionalDetails: details, willRetry: true }, false).details).toBe(details)
  })

  it('offers a distinct retry button alongside the original terminal capacity error', async () => {
    const error = { message: 'Selected model is at capacity.', codexErrorInfo: 'serverOverloaded', willRetry: false }
    const html = await renderToString(h(ThreadErrorRow, { error, allowRetry: true }))
    expect(html).toContain(error.message)
    expect(html).not.toContain('Server is busy')
    expect(html).not.toContain('aria-expanded')
    expect(html).toContain('data-error-action="retry"')
    expect(await render(error, false)).not.toContain('data-error-action')
    expect(await renderToString(h(ThreadErrorRow, { error, readOnly: true, allowRetry: true }))).not.toContain('data-error-action')
  })
})
