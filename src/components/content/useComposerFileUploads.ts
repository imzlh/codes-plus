import { computed, reactive, ref } from 'vue'
import { uploadFile, type FileUploadOptions } from '../../api/codexGateway'

export type ComposerFileAttachment = { label: string; path: string; fsPath: string }

export type ComposerFileUploadStatus = 'uploading' | 'processing' | 'failed' | 'ready'

export type ComposerFileUpload = {
  id: number
  label: string
  file?: File
  status: ComposerFileUploadStatus
  percent: number | null
  attachment?: ComposerFileAttachment
  groupId?: string
  controller?: AbortController
}

export type ComposerFileUploadGroup = {
  id: string
  name: string
  itemIds: number[]
}

export type ComposerFileUploadSource = {
  file: File
  label?: string
}

type UploadFile = (file: File, options?: FileUploadOptions) => Promise<string | null>

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/')
}

function fileLabel(filePath: string): string {
  const parts = normalizePath(filePath).split('/').filter(Boolean)
  return parts[parts.length - 1] || filePath
}

function createGroupId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function useComposerFileUploads(upload: UploadFile = uploadFile) {
  let nextId = 0
  const items = ref<ComposerFileUpload[]>([])
  const groups = ref<ComposerFileUploadGroup[]>([])

  const attachments = computed<ComposerFileAttachment[]>(() => items.value
    .filter((item): item is ComposerFileUpload & { attachment: ComposerFileAttachment } => (
      item.status === 'ready' && Boolean(item.attachment)
    ))
    .map(item => ({ ...item.attachment })))
  const pendingCount = computed(() => items.value.filter(item => (
    item.status === 'uploading' || item.status === 'processing'
  )).length)
  const failedCount = computed(() => items.value.filter(item => item.status === 'failed').length)
  const hasIncomplete = computed(() => items.value.some(item => item.status !== 'ready'))

  function findItem(id: number): ComposerFileUpload | undefined {
    return items.value.find(item => item.id === id)
  }

  function itemIsCurrent(item: ComposerFileUpload, controller: AbortController): boolean {
    return items.value.includes(item) && item.controller === controller
  }

  function startUpload(item: ComposerFileUpload): Promise<void> {
    if (!item.file || !items.value.includes(item) || item.controller) return Promise.resolve()

    const file = item.file
    const controller = new AbortController()
    item.controller = controller
    item.status = 'uploading'
    item.percent = null

    const options: FileUploadOptions = {
      signal: controller.signal,
      onProgress(loaded, total) {
        if (!itemIsCurrent(item, controller)) return
        item.percent = total && total > 0 ? Math.floor((loaded * 100) / total) : null
      },
      onUploaded() {
        if (!itemIsCurrent(item, controller)) return
        item.status = 'processing'
      },
    }

    return upload(file, options).then((serverPath) => {
      if (!itemIsCurrent(item, controller) || controller.signal.aborted) return
      item.controller = undefined
      if (!serverPath) {
        item.status = 'failed'
        item.percent = null
        return
      }
      const normalized = normalizePath(serverPath)
      item.attachment = { label: item.label, path: normalized, fsPath: normalized }
      item.file = undefined
      item.status = 'ready'
      item.percent = 100
    }).catch(() => {
      if (!itemIsCurrent(item, controller) || controller.signal.aborted) return
      item.controller = undefined
      item.status = 'failed'
      item.percent = null
    })
  }

  function addExistingAttachment(filePath: string, customLabel?: string): ComposerFileUpload | null {
    const normalized = normalizePath(filePath)
    if (!normalized || attachments.value.some(item => item.fsPath === normalized)) return null
    const item = reactive<ComposerFileUpload>({
      id: ++nextId,
      label: customLabel?.trim() || fileLabel(normalized),
      status: 'ready',
      percent: 100,
      attachment: {
        label: customLabel?.trim() || fileLabel(normalized),
        path: normalized,
        fsPath: normalized,
      },
    })
    items.value = [...items.value, item]
    return item
  }

  function addExistingAttachments(existing: ComposerFileAttachment[]): void {
    for (const attachment of existing) {
      if (!attachment || typeof attachment.path !== 'string') continue
      const normalized = normalizePath(attachment.fsPath || attachment.path)
      if (!normalized || attachments.value.some(item => item.fsPath === normalized)) continue
      const label = typeof attachment.label === 'string' && attachment.label.trim()
        ? attachment.label
        : fileLabel(normalized)
      items.value = [...items.value, reactive<ComposerFileUpload>({
        id: ++nextId,
        label,
        status: 'ready',
        percent: 100,
        attachment: { label, path: normalizePath(attachment.path), fsPath: normalized },
      })]
    }
  }

  function addFiles(sources: ComposerFileUploadSource[], groupId?: string): ComposerFileUpload[] {
    const added: ComposerFileUpload[] = []
    for (const source of sources) {
      if (!source?.file) continue
      const item = reactive<ComposerFileUpload>({
        id: ++nextId,
        label: source.label?.trim() || source.file.name,
        file: source.file,
        status: 'uploading',
        percent: null,
        groupId,
      })
      items.value = [...items.value, item]
      added.push(item)
    }
    for (const item of added) {
      item.status = 'uploading'
      void startUpload(item)
    }
    return added
  }

  function addFolder(files: File[]): ComposerFileUploadGroup | null {
    if (files.length === 0) return null
    const firstPath = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath || files[0].name
    const name = firstPath.split('/').filter(Boolean)[0] || 'Folder'
    const group: ComposerFileUploadGroup = { id: createGroupId(), name, itemIds: [] }
    groups.value = [...groups.value, group]
    const added = addFiles(files.map(file => ({
      file,
      label: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
    })), group.id)
    groups.value = groups.value.map(candidate => (
      candidate.id === group.id ? { ...candidate, itemIds: added.map(item => item.id) } : candidate
    ))
    return groups.value.find(candidate => candidate.id === group.id) ?? group
  }

  function retry(id: number): Promise<void> {
    const item = findItem(id)
    if (!item || item.status !== 'failed' || !item.file) return Promise.resolve()
    return startUpload(item)
  }

  function remove(id: number): void {
    const item = findItem(id)
    if (!item) return
    item.controller?.abort()
    items.value = items.value.filter(candidate => candidate.id !== id)
    groups.value = groups.value
      .map(group => ({ ...group, itemIds: group.itemIds.filter(itemId => itemId !== id) }))
      .filter(group => group.itemIds.length > 0)
  }

  function removeGroup(groupId: string): void {
    const group = groups.value.find(candidate => candidate.id === groupId)
    if (!group) return
    const ids = new Set(group.itemIds)
    for (const item of items.value) {
      if (ids.has(item.id)) item.controller?.abort()
    }
    items.value = items.value.filter(item => !ids.has(item.id))
    groups.value = groups.value.filter(candidate => candidate.id !== groupId)
  }

  function groupItems(group: ComposerFileUploadGroup): ComposerFileUpload[] {
    const currentGroup = groups.value.find(candidate => candidate.id === group.id) ?? group
    const ids = new Set(currentGroup.itemIds)
    return items.value.filter(item => ids.has(item.id))
  }

  function reset(existing: ComposerFileAttachment[] = []): void {
    for (const item of items.value) item.controller?.abort()
    items.value = []
    groups.value = []
    addExistingAttachments(existing)
  }

  return {
    items,
    groups,
    attachments,
    pendingCount,
    failedCount,
    hasIncomplete,
    addExistingAttachment,
    addExistingAttachments,
    addFiles,
    addFolder,
    retry,
    remove,
    removeGroup,
    groupItems,
    reset,
  }
}
