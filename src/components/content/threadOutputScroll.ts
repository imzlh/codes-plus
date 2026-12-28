export const COMMAND_OUTPUT_BOTTOM_THRESHOLD = 10

export type ScrollMetrics = Pick<HTMLElement, 'scrollHeight' | 'clientHeight' | 'scrollTop'>

export function outputBottomGap(output: ScrollMetrics): number {
  return Math.max(0, output.scrollHeight - output.clientHeight - output.scrollTop)
}

export function isOutputAtBottom(output: ScrollMetrics): boolean {
  return outputBottomGap(output) <= COMMAND_OUTPUT_BOTTOM_THRESHOLD
}

export function commandOutputBottom(output: ScrollMetrics, followsOutput: boolean): number | undefined {
  if (!followsOutput) return undefined
  return Math.max(0, output.scrollHeight - output.clientHeight)
}
