# AI 维护入口地图

这份文档用于降低小功能修改的定位成本。开始改代码前，先按目标区域读取对应入口，避免从巨型文件重新摸索。

## 快速判断

- 应用级纯配置、偏好读写、导出文本、账号展示文本、Skills Hub try 文案：先看 `src/app/`，再看 `src/App.vue` 的薄包装调用。
- 聊天消息渲染、Markdown、代码高亮：先看 `src/components/content/ThreadConversation.vue`，再看 `llm-wiki/wiki/concepts/realtime-chat-rendering.md`。
- 工具组与用时折叠：在 `src/components/content/` 顺查 `threadWorkedGrouping.ts`（分组、实时状态）、`activitySummary.ts`（动作摘要）、`ThreadWorkedTurn.vue` / `ThreadActivityGroup.vue`（两级折叠）和 `ThreadDisclosure.vue`（进出动效）。
- 浮窗与图片预览的进出过渡：查 `src/components/ui/OverlayTransition.vue` 和调用方的挂载条件。
- 输入与历史编辑：`ThreadComposer.vue` / `threadComposerDraft.ts` 管目标模式和草稿；`ThreadGoalRow.vue` 管已保存目标；`ThreadHistoryMessageEditor.vue` 与输入框共用 `useComposerImages.ts`；权限确认共用 `FullAccessDialog.vue`。以上均在 `src/components/content/`。
- Plan 卡片解析、复制文本、步骤状态：先看 `src/components/content/threadPlanUtils.ts` 和对应单测。
- 文件链接解析、路径归一化、图片代理 URL：先看 `src/components/content/threadFileLinks.ts` 和对应单测。
- 文件变更聚合、diff viewer 行解析、文件变更复制文本：先看 `src/components/content/threadFileChanges.ts` 和对应单测。
- 消息复制文本、助手回复按 turn 合并、fork anchor 计算：先看 `src/components/content/threadMessageActions.ts` 和对应单测。
- 线程列表、项目分组、置顶、侧栏菜单：先看 `src/components/sidebar/SidebarThreadTree.vue` 和 `src/components/sidebar/pinnedThreadUtils.ts`。
- 活动视图和附加入口：`src/components/sidebar/AppSidebar.vue` 保存视图状态，`sidebarActivity.ts` 按优先级与本地日期分组，`SidebarDestinations.vue` / `SidebarCustomization.vue` 管理「更多」及固定入口。
- 全局线程状态、实时通知、消息合并、队列、workspace roots：先看 `src/composables/useDesktopState.ts`。
- Goal 重试的错误显示：`src/composables/goalRetryActivity.ts` 管运行中的临时遮盖和失效，`goalRetryHistory.ts` 管已确认恢复的历史投影；两者都不调度重试。服务端顺查 `goalRetryObserver.ts`、`goalRetryStartWatch.ts`、`goalRetryTurnAttribution.ts` 和 `goalRetryLinksStore.ts`：有上限的启动前缀监听只确认临时状态，完成校验通过后才保存恢复关联；后续 Agent 输入由 `externalThreadEvents.ts` 已有增量读取传递回合标识撤销。同步复用现有 SSE 和历史分页，不向浏览器传原生上下文。
- 引导丢工具或重复发送：查 `submitSteer`、`mergeLiveMessagesIntoTranscript`、`src/api/codexGateway.ts` 的 `steerThreadTurn` 和 `src/server/codexAppServerBridge.ts` 的 `BackendQueueProcessor`。队列引导与自动出队共用领取逻辑；引导的 RPC 回执和 SSE 用户消息可能不同时到达。
- 多标签页队列不同步：`GET /codex-api/thread-queue-state` 只读快照。查 `codes/queue/add`、`codes/queue/reorder`、`codes/queue/remove`、`codes/queue/steer` 和 `thread/queue/changed` 通知，编辑须等移除成功再回填。
- 通信：`src/api/codexRpcClient.ts` 复用按需 WebSocket RPC 和单条 SSE；服务端看 `src/server/rpcWs.ts`、`sseNotificationBatch.ts`、`sseNotificationProjection.ts`。投影解码在 `src/api/sseNotificationProjection.ts`，帧内合并在 `src/composables/notificationBatch.ts`。
- 历史与重连：`src/server/threadHistory.ts` 分页读取，`toolOutputProjection.ts` 限制输出预览，`codexAppServerBridge.ts` 分发请求。Web 退出查 `src/cli/signalLifecycle.ts`，后台回合与审批查 `src/server/codexAppServerKeeper.ts`。
- 本地图片、文件、目录浏览、文本编辑：先看 `src/server/localResourceMiddleware.ts` 和 `src/server/localBrowseUi.ts`。不要在 `vite.config.ts` 或 `src/server/httpServer.ts` 里重复写 `/codex-local-*` 逻辑。
- 本地 Skills 页面：先看 `src/components/content/SkillsHub.vue`、`src/server/skillsRoutes.ts` 和 `src/app/directoryTry.ts`。

## 目录职责

- `src/app/`：承接顶层应用的纯逻辑和稳定配置，例如 localStorage 偏好、设置帮助文案、账号显示文本、会话 Markdown 导出和 Skills Hub try 文案。这里不放 Vue 响应式状态。
- `src/components/`：只负责 UI 结构、交互事件和局部展示工具。组件之间通过 props/emits 连接，避免跨组件直接访问全局状态。
- `src/composables/`：放响应式状态和跨组件业务流程，例如线程列表、消息、实时事件、队列、workspace roots。
- `src/api/`：前端到后端的调用边界，统一封装 HTTP/RPC 请求和响应归一化。
- `src/server/`：运行于 Bun 的 Codex app-server bridge、本地资源服务和 Skills routes 等。
- `src/types/`：跨层共享的 TypeScript 类型；只被单个模块使用的类型优先留在该模块附近。

## 复现范围

- 已迁移源项目的源码、配置、脚本、公开资源和文档，使当前仓库可按 Vue/TypeScript/Vite 项目独立安装、构建和测试。
- 未迁移本地状态和生成产物：`.git/`、`.trellis/`、`.claude/`、`.codex/`、`.gemini/`、`.agent/`、`.agents/`、`node_modules/`、`dist/`、`release/`、`.env`、`.DS_Store`、源项目 `AGENTS.md`。

## 修改原则

- 优先抽纯函数、共享中间件、小 composable；不要继续把新逻辑塞进 `App.vue`、`ThreadConversation.vue`、`useDesktopState.ts`、`codexAppServerBridge.ts`。
- `App.vue` 仍是编排入口；新增可测试的纯逻辑时优先放入 `src/app/` 或已有工具模块，再由 `App.vue` 引用。
- 保持现有 public interface：组件 props/emits、`useDesktopState()` 返回结构、`codexGateway.ts` 导出、HTTP 路径和 RPC method 不应为重构而改变。
- 改跨层功能时先画清数据流：server bridge -> gateway -> state/composable -> component。
- 视觉修改必须检查 light/dark；聊天渲染和实时流修改必须参考 realtime rendering wiki，避免破坏缓存和 `v-memo`。

## 常用验证

- 类型检查：`bun run typecheck`；全量单测：`bun run test:unit`。
- 生产页面验收：`bun run build` 后用新 `dist/` 和隔离的 Bun CLI。后台重连见[运行时回归](tests/cli-runtime.md#bun-cli-重启时保留回合)。
- 本地资源：`bun run test:unit src/server/localResourceMiddleware.test.ts`
- 消息引导与队列：`bun run test:unit src/api/codexGateway.test.ts src/composables/useDesktopState.test.ts src/server/codexAppServerBridge.queue.test.ts src/server/codexAppServerBridge.lifecycle.test.ts`
- 通信：`bun run test:unit src/api/codexRpcClient.test.ts src/server/rpcWs.test.ts src/server/sseNotificationProjection.test.ts src/server/codexAppServerKeeper.test.ts`
- 组内摘要与折叠：`bun run test:unit src/components/content/threadWorkedGrouping.test.ts src/components/content/activitySummary.test.ts`。浏览器再查[引导时序](tests/threads-git.md#消息队列与停止)及[通用 UI 回归](tests/ui-regressions.md)。
