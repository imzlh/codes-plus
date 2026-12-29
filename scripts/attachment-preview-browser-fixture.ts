import { createApp, h, ref } from 'vue'
import '../src/style.css'
import ThreadAttachmentPreview from '../src/components/content/ThreadAttachmentPreview.vue'

const images = ['first', 'retry'].map(name => new URL('/fixture-' + name + '.png', location.origin).href)

createApp({
  setup() {
    const open = ref(false)
    return () => [
      h('button', {
        type: 'button',
        onClick: () => { open.value = true },
      }, 'Open image preview'),
      open.value ? h(ThreadAttachmentPreview, {
        images,
        files: [],
        initialIndex: 0,
        cwd: '/fixture',
        onClose: () => { open.value = false },
      }) : null,
    ]
  },
}).mount('#app')
