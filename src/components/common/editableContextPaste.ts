export type EditableContextPasteRequest = {
  /** The editor, its selection and its value still belong to this action. */
  isCurrent: () => boolean
  /** Insert through the editor's native undo-aware text editing path. */
  insertText: (text: string) => boolean
}

export type EditableContextPasteHandler = (request: EditableContextPasteRequest) => Promise<boolean>

const handlers = new WeakMap<HTMLElement, EditableContextPasteHandler>()

/** Rich editors can share their keyboard-paste behavior with the app menu. */
export function registerEditableContextPasteHandler(
  element: HTMLElement,
  handler: EditableContextPasteHandler,
): () => void {
  handlers.set(element, handler)
  return () => {
    if (handlers.get(element) === handler) handlers.delete(element)
  }
}

export function getEditableContextPasteHandler(element: HTMLElement): EditableContextPasteHandler | undefined {
  return handlers.get(element)
}

export type ContextClipboardPayload = { text: string; images: File[] }

type ClipboardReader = {
  read?: () => Promise<readonly ClipboardItem[]>
  readText?: () => Promise<string>
}

/** Never apply a delayed permission result to a newer draft or selection. */
export async function runContextClipboardPaste(
  request: EditableContextPasteRequest,
  clipboard: ClipboardReader | null | undefined,
  apply: (payload: ContextClipboardPayload) => boolean,
): Promise<boolean> {
  if (!request.isCurrent()) return false
  try {
    const payload = await readContextClipboardPayload(clipboard)
    return request.isCurrent() && apply(payload)
  } catch {
    return false
  }
}

/** Read one representation per image, alongside the clipboard's plain text. */
export async function readContextClipboardPayload(clipboard: ClipboardReader | null | undefined): Promise<ContextClipboardPayload> {
  if (!clipboard) throw new Error('Clipboard reading is unavailable')
  if (typeof clipboard.read !== 'function') {
    if (typeof clipboard.readText !== 'function') throw new Error('Clipboard reading is unavailable')
    return { text: await clipboard.readText(), images: [] }
  }

  let items: readonly ClipboardItem[]
  try {
    items = await clipboard.read()
  } catch (error) {
    // Some browsers expose read() without supporting its payload API. A
    // permission denial must stay visible instead of silently pasting text only.
    if (!(error instanceof Error && error.name === 'NotSupportedError') || typeof clipboard.readText !== 'function') throw error
    return { text: await clipboard.readText(), images: [] }
  }

  let text: string | undefined
  const images: File[] = []
  for (const item of items) {
    if (text === undefined && item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text()
    const imageType = item.types.find(type => type.startsWith('image/'))
    if (!imageType) continue
    const blob = await item.getType(imageType)
    // A ClipboardItem can contain several encodings of the same image. The
    // first supported image representation creates exactly one attachment.
    const extension = imageType.slice('image/'.length).replace(/[^a-z0-9]/giu, '') || 'png'
    images.push(new File([blob], 'pasted-image-' + Date.now() + '-' + (images.length + 1) + '.' + extension, { type: imageType }))
  }

  if (text !== undefined || images.length || !items.length) return { text: text ?? '', images }
  if (typeof clipboard.readText === 'function') return { text: await clipboard.readText(), images: [] }
  throw new Error('The clipboard has no supported text or image')
}
