import { createApp, h, ref } from 'vue'
import '../src/style.css'
import ThreadAttachmentPreview from '../src/components/content/ThreadAttachmentPreview.vue'
import ThreadImageThumbnail from '../src/components/content/ThreadImageThumbnail.vue'
import ThreadMessageAttachments from '../src/components/content/ThreadMessageAttachments.vue'
import ThreadAttachmentFile from '../src/components/content/ThreadAttachmentFile.vue'

const images = ['first', 'retry'].map(name => new URL('/fixture-' + name + '.png', location.origin).href)

createApp({
  setup() {
    const open = ref(false)
    const thumbnailSource = ref(images[0]!)
    const owner = ref({ threadId: 'fixture-thread', turnId: 'fixture-turn', itemId: 'fixture-item' })
    const file = { label: 'fixture.txt', path: '/fixture.txt' }
    Object.assign(window, { attachmentFixture: {
      changeOwner: () => { owner.value = { ...owner.value, threadId: owner.value.threadId + '-next' } },
      changeThumbnail: () => { thumbnailSource.value = thumbnailSource.value === images[0] ? images[1]! : images[0]! },
    } })
    return () => [
      h('button', {
        id: 'open-preview',
        type: 'button',
        onClick: () => { open.value = true },
      }, 'Open image preview'),
      h('div', { id: 'thumbnail-fixture' }, [h(ThreadImageThumbnail, {
        src: thumbnailSource.value, owner: owner.value, alt: 'Fixture thumbnail', onOpen: () => { open.value = true },
      })]),
      h('div', { id: 'file-card-fixture' }, [h(ThreadMessageAttachments, { images: [], files: [file], cwd: '/fixture', owner: owner.value })]),
      h('div', { id: 'file-preview-fixture' }, [h(ThreadAttachmentFile, { file, cwd: '/fixture' })]),
      open.value ? h(ThreadAttachmentPreview, {
        images,
        files: [],
        initialIndex: 0,
        cwd: '/fixture',
        owner: owner.value,
        onClose: () => { open.value = false },
      }) : null,
    ]
  },
}).mount('#app')
