import { encodeBrowsePath, isAbsoluteLikePath, normalizePathForUi } from '../../pathUtils'
import { joinPath, normalizeAbsolutePath } from '../../utils/pathHelpers'
import { resolveRelativePath } from './threadFileLinks'

export function attachmentFileUrl(path: string, cwd: string): string {
  const source = normalizePathForUi(path)
  if (!source || source.startsWith('//')) return ''
  if (/^[a-z][a-z0-9+.-]*:/iu.test(source) && !source.startsWith('file:///') && !isAbsoluteLikePath(source)) return ''
  const base = normalizePathForUi(cwd)
  const candidate = base.startsWith('\\\\') && !isAbsoluteLikePath(source) && !source.startsWith('file:///')
    ? joinPath(base, source)
    : source
  const resolved = candidate.startsWith('\\\\') ? normalizeAbsolutePath(candidate) : resolveRelativePath(candidate, base)
  if (!isAbsoluteLikePath(resolved) || /[\r\n\0]/u.test(resolved)) return ''
  return resolved.startsWith('/')
    ? '/codex-local-browse' + encodeBrowsePath(resolved)
    : '/codex-local-file?path=' + encodeURIComponent(resolved)
}
