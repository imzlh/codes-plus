import { computed, reactive, ref } from 'vue'
import { uploadFile } from '../../api/codexGateway'
import { t } from '../../composables/useUiLanguage'
import { getPathLeafName } from '../../pathUtils'
import type { HistoryImageFile } from '../../types/codex'
import { toRenderableImageUrl } from '../../utils/imageUrls'
import { canCompressComposerImage, compressComposerImage } from './compressComposerImage'

export type ComposerImage = {
  id: number
  name: string
  previewUrl: string
  url: string
  status: 'compressing' | 'uploading' | 'processing' | 'failed' | 'missing' | 'ready'
  percent: number | null
  fileId?: string
  file?: File
  controller?: AbortController
}

export type ComposerImageDraft = {
  imageUrls: string[]
  /** Only history edits can carry existing attachments without a URL. */
  imageFiles?: HistoryImageFile[]
  incompleteImages?: Array<{ index: number; name: string }>
}

export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(file.name)
}

function namedImage(file: File): File {
  if (file.name.trim()) return file
  const now = new Date()
  const timestamp = [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()]
    .map(part => String(part).padStart(2, '0')).join('-')
  const ext = file.type.slice('image/'.length).replace(/[^a-z0-9]+/gi, '') || 'png'
  return new File([file], `pasted-image-${timestamp}.${ext}`, { type: file.type || 'image/png' })
}

export function useComposerImages() {
  let nextId = 0
  const selectedImages = ref<ComposerImage[]>([])
  const previewIndex = ref<number | null>(null)
  const previewImages = computed(() => selectedImages.value.filter(image => image.previewUrl))
  const hasIncompleteImages = computed(() => selectedImages.value.some(image => image.status !== 'ready'))
  const imageDraft = computed<ComposerImageDraft>(() => {
    const draft: ComposerImageDraft = { imageUrls: [] }
    selectedImages.value.forEach((image, index) => {
      if (image.fileId) (draft.imageFiles ??= []).push({ index, fileId: image.fileId })
      else if (image.url) draft.imageUrls.push(image.url)
      else (draft.incompleteImages ??= []).push({ index, name: image.name })
    })
    return draft
  })

  function release(image: ComposerImage): void {
    image.controller?.abort()
    if (image.previewUrl.startsWith('blob:')) URL.revokeObjectURL(image.previewUrl)
  }

  function removeImage(id: number): void {
    const image = selectedImages.value.find(item => item.id === id)
    if (!image) return
    release(image)
    selectedImages.value = selectedImages.value.filter(item => item.id !== id)
  }

  function replaceImages(draft: ComposerImageDraft): void {
    previewIndex.value = null
    selectedImages.value.forEach(release)
    // Missing uploads and saved file IDs both use positions in the complete
    // selection. Restore them together before assigning names and preview slots.
    const extras: Array<HistoryImageFile | { index: number; name: string }> = []
    for (const saved of draft.imageFiles ?? []) {
      if (Number.isInteger(saved?.index) && saved.index >= 0 && saved.fileId?.trim()) extras.push(saved)
    }
    if (Array.isArray(draft.incompleteImages)) {
      for (const entry of draft.incompleteImages) {
        if (!Number.isInteger(entry?.index) || entry.index < 0 || typeof entry.name !== 'string') continue
        extras.push({ index: entry.index, name: entry.name })
      }
    }
    const slots: Array<string | typeof extras[number]> = [...draft.imageUrls]
    for (const entry of extras.sort((a, b) => a.index - b.index)) slots.splice(entry.index, 0, entry)
    selectedImages.value = slots.map((value, index): ComposerImage => {
      if (typeof value !== 'string') {
        const slot = { id: ++nextId, previewUrl: '', url: '', percent: null }
        return 'fileId' in value
          ? { ...slot, status: 'ready', fileId: value.fileId, name: t('Image {index}', { index: index + 1 }) }
          : { ...slot, status: 'missing', name: value.name }
      }
      const url = /^blob:/i.test(value.trim()) ? '' : toRenderableImageUrl(value)
      const path = url.startsWith('/codex-local-image?') ? new URLSearchParams(url.split('?')[1]).get('path') : null
      return {
        id: ++nextId, name: path ? getPathLeafName(path) : t('Image {index}', { index: index + 1 }),
        previewUrl: url, url, status: url ? 'ready' : 'missing', percent: null,
      }
    })
  }

  async function startUpload(image: ComposerImage): Promise<void> {
    if (!image.file || image.controller || !selectedImages.value.includes(image)) return
    const controller = new AbortController()
    image.controller = controller
    image.percent = null
    if (image.status === 'compressing') {
      const original = image.file
      const prepared = await compressComposerImage(original, controller.signal).catch(() => original)
      if (controller.signal.aborted) return
      // Retry the very same bytes on transport failure, without re-encoding.
      image.file = prepared
      image.name = prepared.name
    }
    image.status = 'uploading'
    const path = await uploadFile(image.file, {
      signal: controller.signal,
      onProgress(loaded, total) {
        image.percent = total ? Math.floor(loaded * 100 / total) : null
      },
      onUploaded() {
        image.status = 'processing'
      },
    }).catch(() => null)
    if (controller.signal.aborted) return
    image.controller = undefined
    if (!path) {
      image.status = 'failed'
      return
    }
    image.file = undefined
    image.url = '/codex-local-image?path=' + encodeURIComponent(path)
    image.status = 'ready'
  }

  function attachImage(input: File, replaceId?: number): void {
    if (!isImageFile(input)) return
    const file = namedImage(input)
    const images = [...selectedImages.value]
    const index = replaceId === undefined ? images.length : images.findIndex(item => item.id === replaceId)
    if (index < 0) return
    const image = reactive<ComposerImage>({
      id: ++nextId, name: file.name, previewUrl: URL.createObjectURL(file), url: '',
      status: canCompressComposerImage(file) ? 'compressing' : 'uploading', percent: null, file,
    })
    if (images[index]) release(images[index])
    images[index] = image
    selectedImages.value = images
    void startUpload(image)
  }

  function replacePreviewImage(index: number, file: File): void {
    const image = previewImages.value[index]
    if (!image || !isImageFile(file)) return
    previewIndex.value = null
    attachImage(file, image.id)
  }

  return {
    selectedImages, hasIncompleteImages, imageDraft, attachImage, retryImage: startUpload, removeImage, replaceImages,
    previewImages, previewIndex, replacePreviewImage,
  }
}
