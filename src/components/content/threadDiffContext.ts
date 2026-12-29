import type { UiFileChange } from '../../types/codex'
import { isAbsoluteLikePath, normalizePathForUi } from '../../pathUtils'
import { joinPath, normalizeAbsolutePath } from '../../utils/pathHelpers'
import { isGlobalContextMenuKey } from '../common/globalContextMenu'
import type { ContextMenuAnchor } from '../common/contextActionMenu'
import { normalizePathDots, normalizePathSeparators, resolveRelativePath } from './threadFileLinks'
import { attachmentFileUrl } from './attachmentFileUrl'

function pathRoot(path: string): string {
  const normalized = normalizePathSeparators(path)
  const unc = normalized.startsWith('//') ? normalized.split('/').filter(Boolean).slice(0, 2) : []
  if (unc.length === 2) return ('//' + unc.join('/')).toLowerCase()
  return normalized.match(/^[A-Za-z]:[/]/u)?.[0].toLowerCase() ?? (normalized.startsWith('/') ? '/' : '')
}

/** Paths describe the current file after a rename, never the display arrow label. */
export function diffContextPaths(change: Pick<UiFileChange, 'path' | 'movedToPath'>, cwd: string) {
  const source = normalizePathForUi(change.movedToPath || change.path)
  const originalBase = normalizePathForUi(cwd.trim())
  const uncBase = originalBase.startsWith(String.fromCharCode(92, 92))
  const candidate = uncBase && !isAbsoluteLikePath(source) ? joinPath(originalBase, source) : source
  const absolute = candidate.startsWith(String.fromCharCode(92, 92))
    ? normalizeAbsolutePath(candidate) : resolveRelativePath(candidate, originalBase)
  const base = uncBase ? normalizePathSeparators(normalizeAbsolutePath(originalBase))
    : normalizePathDots(normalizePathSeparators(originalBase))
  const root = pathRoot(absolute)
  const baseRoot = pathRoot(base)
  let relative: string | null = null
  if (root && root === baseRoot) {
    const fileParts = normalizePathSeparators(absolute).slice(root.length).split('/').filter(Boolean)
    const baseParts = base.slice(baseRoot.length).split('/').filter(Boolean)
    const same = (a: string, b: string) => root === '/' ? a === b : a.toLowerCase() === b.toLowerCase()
    let common = 0
    while (common < fileParts.length && common < baseParts.length && same(fileParts[common], baseParts[common])) common++
    relative = [...baseParts.slice(common).map(() => '..'), ...fileParts.slice(common)].join('/') || '.'
  } else if (!root && !baseRoot) {
    relative = absolute
  }
  const browse = attachmentFileUrl(source, originalBase)
  const edit = browse.startsWith('/codex-local-browse/') ? browse.replace('/codex-local-browse', '/codex-local-edit') : ''
  return { absolute, relative, browse, edit }
}

/** Component-owned menus use the actual clicked descendant as their anchor. */
export function diffContextAnchor(event: MouseEvent | KeyboardEvent): ContextMenuAnchor | null {
  if (event.defaultPrevented || (event instanceof KeyboardEvent && !isGlobalContextMenuKey(event))) return null
  const scope = event.currentTarget
  const source = event.target
  if (!(scope instanceof HTMLElement) || !(source instanceof Element)
    || (source instanceof HTMLElement && source.isContentEditable)
    || source.closest('input, textarea, select, [role="textbox"]')) return null
  const candidate = source.closest<HTMLElement>('button, a[href], [tabindex]')
  let target: Element | null = candidate instanceof HTMLElement && scope.contains(candidate) ? candidate : source
  while (target && !(target instanceof HTMLElement)) target = target.parentElement
  if (!(target instanceof HTMLElement) || !scope.contains(target)) return null
  if (event instanceof MouseEvent) return { target, x: event.clientX, y: event.clientY }
  const bounds = target.getBoundingClientRect()
  return { target, x: bounds.left, y: bounds.bottom }
}

/** Keep a saved selection scoped to this file and omit the nonselectable gutters. */
export function selectedDiffContextText(scope: HTMLElement, anchor: ContextMenuAnchor, keyboard: boolean): string {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed || !scope.contains(selection.anchorNode)
    || !scope.contains(selection.focusNode)) return ''
  const range = selection.getRangeAt(0)
  if (!range.intersectsNode(anchor.target)) return ''
  if (!keyboard && !Array.from(range.getClientRects()).some(bounds => anchor.x >= bounds.left
    && anchor.x <= bounds.right && anchor.y >= bounds.top && anchor.y <= bounds.bottom)) return ''
  const code = scope.querySelectorAll<HTMLElement>('.diff-viewer-line-code')
  if (!code.length) return selection.toString()
  const lines: string[] = []
  for (const element of code) {
    if (!range.intersectsNode(element)) continue
    const contents = document.createRange()
    contents.selectNodeContents(element)
    const clipped = range.cloneRange()
    if (range.compareBoundaryPoints(Range.START_TO_START, contents) < 0) clipped.setStart(contents.startContainer, contents.startOffset)
    if (range.compareBoundaryPoints(Range.END_TO_END, contents) > 0) clipped.setEnd(contents.endContainer, contents.endOffset)
    lines.push(clipped.toString())
  }
  return lines.join('\n')
}
