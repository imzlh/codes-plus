import { createApp, h } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import McpServersPanel from '../src/components/content/McpServersPanel.vue'

const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: '/thread/:threadId', name: 'thread', component: McpServersPanel }],
})

void router.push('/thread/thread-browser-fixture').then(() => {
  createApp({ render: () => h(RouterView) }).use(router).mount('#app')
})
