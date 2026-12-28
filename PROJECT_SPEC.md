# CodeS Plus — Project Specification

## Overview

**CodeS Plus** is an independently maintained fork of [CodeS](https://github.com/Apricity7117/CodeS). It connects desktop and mobile browsers to a local [OpenAI Codex](https://github.com/openai/codex) `app-server`.

- **CodeS Plus maintainer:** [imzlh](https://github.com/imzlh)
- **Original [codex-mobile](https://github.com/friuns2/codex-mobile) authors:** Pavel Voronin and Igor Levochkin. CodeS is based on their project.
- **License:** [MIT](./LICENSE)
- **Repository:** https://github.com/imzlh/codes-plus

## Architecture

```
┌──────────────────────────────────────────────────────────┐
│  Browser (Vue 3 SPA)                                     │
│  ┌────────────┐  ┌──────────────┐  ┌──────────────────┐ │
│  │ App.vue     │  │ Composables  │  │ API Layer        │ │
│  │ (Router)    │──│ useDesktop   │──│ codexGateway     │ │
│  │             │  │ State        │  │ codexRpcClient   │ │
│  └────────────┘  └──────────────┘  └────────┬─────────┘ │
└─────────────────────────────────────────────┼───────────┘
                                              │ WS/SSE/HTTP
┌─────────────────────────────────────────────┼───────────┐
│  Bun Web server                             │           │
│  ┌──────────────────────────────────────────┼─────────┐ │
│  │ Express / Vite Middleware                │         │ │
│  │  ┌───────────────────┐  ┌───────────────┴───────┐ │ │
│  │  │ Auth Middleware    │  │ Codex Bridge          │ │ │
│  │  │ (password, cookie) │  │ /codex-api/*          │ │ │
│  │  └───────────────────┘  └───────────┬───────────┘ │ │
│  └─────────────────────────────────────┼─────────────┘ │
│                                        │ keeper / stdio │
│  ┌─────────────────────────────────────┼─────────────┐ │
│  │ codex app-server                    │             │ │
│  │ JSON-RPC over newline-delimited I/O │             │ │
│  └───────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────┘
```

### Key Architectural Decisions

- **State**: `useDesktopState` manages shared thread, message and model state. Components own local interaction state.
- **Realtime transport**: A page shares one SSE stream for notifications and reuses a same-origin WebSocket for on-demand JSON-RPC. HTTP serves resources such as file uploads and read-only queue snapshots. No periodic transcript polling is required.
- **Web process lifecycle**: On Linux and macOS, Bun uses a detached keeper by default. Restarting the Web process with the same `CODEX_HOME` and launch directory reconnects to the running worker. Active turns and pending approvals keep it alive. An idle keeper with no client exits after 30 seconds. An explicit Codex CLI restart is rejected while busy.
- **Shared bridge state**: A global singleton (`AppServerProcess` + `MethodCatalog`) survives Vite HMR reloads during development.

## Tech Stack

| Layer | Technology | Version |
|---|---|---|
| Frontend framework | Vue 3 (Composition API, `<script setup>`) | ^3.5 |
| Routing | Vue Router 4 | ^4.6 |
| Styling | Tailwind CSS 4 (via `@tailwindcss/vite`) | ^4.1 |
| Build tool | Vite 6 | ^6.1 |
| Type checking | TypeScript 5, vue-tsc 2 | ^5.7 / ^2.2 |
| Server | Express 5 | ^5.1 |
| CLI framework | Commander 13 | ^13.1 |
| Runtime | Bun (runs TypeScript directly) | >= 1.4.5 |

## Project Structure

```
codes-plus/
├── src/
│   ├── api/                          # Backend communication layer
│   │   ├── codexGateway.ts           # High-level API (threads, turns, models)
│   │   ├── codexRpcClient.ts         # WebSocket RPC and shared SSE subscription
│   │   ├── codexErrors.ts            # Error normalization
│   │   ├── appServerDtos.ts          # Raw DTO types from app-server
│   │   └── normalizers/v2.ts         # DTO → UI type transformers
│   ├── components/
│   │   ├── content/                  # Main content area
│   │   │   ├── ThreadConversation.vue  # Message list with scroll management
│   │   │   ├── ThreadComposer.vue      # Input + model/reasoning selectors
│   │   │   ├── ComposerModelPicker.vue # Model filter + effort controls
│   │   │   ├── threadWorkedGrouping.ts # Transcript and tool disclosures
│   │   │   └── ContentHeader.vue       # Page title bar
│   │   ├── sidebar/                  # Left panel
│   │   │   ├── SidebarThreadTree.vue   # Thread list grouped by project
│   │   │   └── SidebarPrimaryNav.vue   # New chat, activity, navigation menus
│   │   ├── layout/
│   │   │   └── DesktopLayout.vue       # Sidebar + content split layout
│   │   └── icons/                    # Tabler icon components
│   ├── composables/
│   │   └── useDesktopState.ts        # Shared thread and turn state
│   ├── server/                       # Bun server (production + dev)
│   │   ├── codexAppServerBridge.ts   # RPC dispatch, queue and SSE stream
│   │   ├── codexAppServerKeeper.ts   # Detached worker and reconnect proxy
│   │   ├── externalThreadEvents.ts   # External turn activity and item notifications
│   │   ├── rpcWs.ts                  # Same-origin WebSocket JSON-RPC
│   │   ├── threadHistory.ts          # Paginated turns and deferred tool output
│   │   ├── httpServer.ts             # Express app for production
│   │   ├── authMiddleware.ts         # Password-based auth
│   │   └── password.ts              # Password generation + comparison
│   ├── cli/
│   │   └── index.ts                  # CLI entry point (Commander)
│   ├── types/
│   │   └── codex.ts                  # UI-layer TypeScript types
│   ├── router/
│   │   └── index.ts                  # Vue Router config
│   ├── App.vue                       # Root component
│   ├── main.ts                       # Vue app bootstrap
│   └── style.css                     # Global Tailwind styles
├── documentation/                    # Codex app-server protocol docs
│   ├── APP_SERVER_DOCUMENTATION.md   # Protocol reference snapshot
│   └── app-server-schemas/           # Materialized JSON + TypeScript schemas
│       ├── json/                     # JSON Schema files (v1, v2, root)
│       └── typescript/               # TypeScript type definitions (v1, v2, root)
├── index.html                        # SPA entry point
├── vite.config.ts                    # Vite config (Vue, Tailwind, bridge middleware)
└── package.json                      # Scripts, deps, bin entry
```

## Features

### Implemented

| Feature | Description |
|---|---|
| Thread management | List, create, rename, archive, restore, delete and fork threads; resume inactive threads on demand |
| Chat conversation | Page through history, edit a sent prompt inline and review tool outputs in place |
| Real-time streaming | SSE updates for agent text, tool activity, public progress summaries and turn lifecycle |
| Busy composer | Steer the active turn or queue a prompt for the next turn |
| Goals | `/goal` enters goal input in the composer; the saved goal has a separate status row and editor |
| Model selection | Filter the model list and choose an effort supported by the selected model |
| Turn interrupt | Stop in-progress agent turns |
| Server request handling | Approve/reject server-initiated requests (command approvals, file changes, tool calls) |
| Sidebar | Switch between projects/recents and activity grouped by priority and local date |
| Project customization | Rename, reorder, remove projects (persisted to localStorage) |
| Unread indicators | Track read/unread state per thread |
| State synchronization | Notifications update the UI directly; the client fetches missing state on demand and after reconnecting |
| Collapsible sidebar | Resizable (260–620px), toggle with Ctrl/Cmd+B |
| Tool activity | Show progress while running. After a successful answer, fold intermediate text and tool calls separately for each user prompt. Keep prompts, final answers and generated images visible. |
| Image generation | Show the status, captions and previews of native image generation and supported generation tools at the original call site. |
| Password auth | Optional password protection with auto-generated passwords in production |
| New thread creation | Start a conversation in a selected project, worktree or without a project |
| Live overlay | Show the current action or public progress summary; keep raw reasoning out of the transcript |

### Goal budgets

After a goal reaches `complete`, `/goal` creates a new goal without confirmation, even for identical text. Only a different objective on an unfinished goal requires replacement confirmation. Both creation and replacement send `tokenBudget: null` to `thread/goal/set`. Resubmitting an unfinished goal with the same text, editing with the pencil, pausing and resuming preserve its cap.

When the budget runs out, the input starts blank and shows the minimum valid cap. The user can enter a higher cap or explicitly remove the limit.

### Work details

Each user message, including a steer within the same turn, starts a separate segment. Segments with intermediate text or tool calls can be expanded independently in transcript order. A single segment with a known duration shows “Worked for …”. When a turn has multiple prompts or no reliable duration, each section shows “Work details” because the server times only the whole turn.

### Conversation scroll

The transcript follows output only while the reader is pinned within 10 px of the actual bottom. A deliberate upward scroll pauses following; returning within that pinned threshold resumes it. The return-to-latest control appears when the reader is more than 96 px from the end. During streaming, jump instantly; while idle, animate a short jump unless reduced motion is enabled. Trigger older-history loading within 200 px of the top and debounce it by 100 ms. Scroll state belongs to the viewed thread, including its visible row, offset within long content and expanded tool output. Route changes, history pagination and live growth keep that anchor. Unloaded history failures stay retryable. A successful idle submission reveals its prompt only when the reader was within 300 px of the end and did not scroll during the request.

For complete, scrollable history with at least four user prompts and 48 px of left gutter, show an independent message navigation rail. It previews only the user's own prompt, jumps or scrubs to that prompt, and does not fetch extra history. Do not show it for a read-only subagent view, incomplete history or insufficient space.

### User images in history

For paginated history and incremental updates, the bridge requests `deferImages: true` on `thread/items/list` and targeted refreshes via `thread/items/read`. Validate each `imageRef` against its turn, item and position in the original `content` array before filtering hidden blocks. Preserve the order of referenced, inline and local images. Read referenced thumbnails near the viewport and cancel stale reads on navigation.

Editing, retrying or undoing a prompt requires resolving its referenced images before `thread/revert` invalidates them. If a read fails, keep the original history intact. A `fileId` alone may not provide a preview; preserve it as an image input in its original attachment position when resending. Keep source keys and file IDs out of visible text and exports.

### Generated images

For `dynamicToolCall`, `functionCallOutput` and `mcpToolCall`, recognize the operation by its tool identity, such as `image_gen.imagegen` or `generate_image`. Only successful calls with structured image content produce previews. Viewers and screenshots stay ordinary tools. Keep text-only results available as tool output and show failures without displaying partial images.

The 4 KiB tool output preview limit applies to text separately from the images. Preserve image order and captions across live updates, history pages and incremental reads. Load deferred text through `thread/items/read`. A function output's `file_id` is not a native image reference and must not trigger `thread/images/read`.

### History actions

Place **Fork from here** beside **Copy response** on eligible assistant replies and **Edit this message** beside **Copy message** on user prompts. Both actions are direct buttons, with no intervening menu.

- **Fork**: `thread/fork` receives the source `threadId` and `excludeTurns: true`. A message-level fork also sends `lastTurnId` to include the selected turn and exclude later turns. Open the new thread without modifying the original.
- **Edit a sent prompt**: Restore the thread if necessary, attempt file recovery for a known workspace, then call `thread/revert` with `{ threadId, beforeTurnId }`. Resubmit from that point. If submission fails after a successful revert, retry the send without repeating the revert.
- **Undo file changes**: `thread/undo-turn-files` is a CodeS operation targeting one turn. It keeps the conversation history intact.

## Communication Protocol

### Browser → CodeS Plus

| Method | Path | Purpose |
|---|---|---|
| WebSocket | `/codex-api/rpc` | JSON-RPC 2.0 requests and replies, correlated by `id`. A disconnect rejects outstanding requests. The next call reconnects without replaying earlier calls. |
| GET | `/codex-api/events?projection=1&deferDiff=1` | Shared SSE stream for notifications and server requests. `ready` identifies the current `runtimeId`. |
| GET | `/codex-api/thread-queue-state` | Read queue snapshots on startup or recovery. Queue writes use per-message RPCs. |
| POST | `/codex-api/upload-file` | Upload attachments with progress feedback. The browser allows 60 seconds without byte progress, then a separate 60 seconds for the response once the upload finishes. |

The composer and sent-message editor convert eligible static PNG, JPEG and BMP images to WebP in the browser before upload, preserving dimensions and transparency. They upload the original if encoding fails or saves no bytes. GIF, APNG, SVG, existing WebP, other files and folder contents pass through unchanged. Progress reflects the file actually sent. A retry reuses the prepared file.

### Bridge → App-Server

The bridge handles CodeS-specific methods locally and sends Codex requests over newline-delimited JSON-RPC to `codex app-server` via the keeper or direct stdio. Approval requests arrive over SSE. The browser recovers pending requests with `codes/serverRequests/pending` and answers with `codes/serverRequests/respond`, scoped to the worker runtime.

Direct guidance sends `turn/steer` with `threadId`, `expectedTurnId` and `input`. The gateway also forwards `clientUserMessageId` when supplied. A successful reply identifies the same `turnId`; the user item may arrive later. A missing or stale turn ID must not silently start a new turn.

For a queued message, `codes/queue/steer` adds `queueId`. Steering, automatic dispatch, editing and deletion compete for the same item. The bridge returns a conflict (409) if another operation already claimed it. It publishes queue changes over SSE and drops `queueId` before forwarding a steer to Codex. A definite refusal restores the item to its original position. A lost upstream receipt does not trigger an automatic resend.

### RPC Methods Used by the Frontend

| Method | Purpose |
|---|---|
| `thread/list` | Fetch a page of threads using the current sort key and cursor |
| `thread/read` | Fetch thread metadata without turn history |
| `thread/turn-page` | Fetch the latest 10 turns or an older page using `beforeTurnId`. Send `deferDiff: true` for large patch summaries and `mode: 'review'` for review data. |
| `codes/thread/turnChanges` | Send `{ threadId, turnId, afterItemId, refreshItemIds }` to read one external turn. Receive `{ threadId, turnId, items, lastItemId }`. |
| `codes/diff/read` | Read one chunk of an expanded file's patch from the bridge. Send `{ ref, offset }` and receive `{ ref, offset, total, text }`. Offsets and lengths count UTF-16 code units. |
| `thread/items/read` | Fetch deferred tool output on demand by thread, turn, and item IDs |
| `thread/images/read` | Fetch one image using the enclosing `threadId`, `turnId` and `itemId`. For a user image, send its original content `index` and the exact `sourceKey` when present. Never retry without a rejected key. For a completed native `imageGeneration` with only a `fileId` or matching `imageRef`, use `index: 0` near the viewport. |
| `thread/start` | Create a new thread |
| `thread/resume` | Resume an inactive thread with `excludeTurns: true` and keep the loaded history |
| `thread/name/set`, `thread/archive`, `thread/unarchive` | Rename, archive or restore a thread |
| `thread/fork`, `thread/revert` | Branch or truncate history at a turn boundary |
| `thread/goal/get`, `thread/goal/set`, `thread/goal/clear` | Read, update or remove the thread goal |
| `thread/settings/update` | Apply settings such as confirmed permissions to a loaded thread |
| `thread/compact/start` | Request context compaction. The empty reply acknowledges the request; show progress until the matching `contextCompaction` item completes. Failure or interruption clears progress without showing success. |
| `turn/start` | Start a new turn |
| `turn/steer`, `codes/queue/steer` | Guide the active turn directly or from the queue |
| `codes/queue/add` | Append `message` to `threadId` or insert it at the optional zero-based `index` |
| `codes/queue/reorder` | Move `queueId` to the position of `targetId` in `threadId` |
| `codes/queue/remove` | Remove `queueId` from `threadId` for deletion or editing. For edits, use the returned `{ message, index }` only after removal succeeds. |
| `turn/interrupt` | Interrupt an in-progress turn |
| `model/list` | List available models |
| `config/read` | Read current model and reasoning effort |

### Notifications Handled by the Frontend

| Notification | Action |
|---|---|
| `turn/started` | Track the active turn; a repeated start must preserve its live items |
| `turn/completed` | Retain visible items and settle the matching turn |
| `thread/status/changed`, `codes/thread/activity` | Update runtime status, including activity from an external writer |
| `codes/thread/itemsChanged` | For `{ threadId, turnId, unresolved: true }`, reconcile a visible thread at most once during the running turn. |
| `thread/queue/changed` | Apply the queued messages for the affected thread |
| `thread/goal/updated`, `thread/goal/cleared` | Update the goal row independently of the composer mode |
| `item/started`, `item/completed` | Reconcile items by turn and item ID. Update a tool result in its original position. |
| `item/agentMessage/delta` | Append to live agent message text |
| `item/commandExecution/outputDelta` | Append command output to its tool row; fetch deferred output on demand |
| `item/fileChange/patchUpdated`, `turn/diff/updated` | Replace the file preview or turn summary with the latest snapshot. An empty turn patch without a file list clears the summary. |
| `item/reasoning/summaryTextDelta`, `item/reasoning/summaryPartAdded` | Update the public progress line without adding a transcript message |
| `thread/tokenUsage/updated` | Refresh the context usage indicator |
| `server/request` | Show pending approval in UI |
| `server/request/resolved` | Remove resolved request from UI |
| `error` | Display error notification |
| `thread/name/updated` | Update the thread title in place |

### External TUI turns

The bridge watches rollout files and ignores turns owned by CodeS. For a running external turn it forwards identified public text, command output and MCP progress deltas over the existing SSE connection. File notifications do not cover database-only writes or guarantee token-by-token updates.

For persisted items the bridge shares `thread/items/read` requests across SSE clients, up to 100 IDs per batch, with large tool output and images deferred. It filters private fields and sends public snapshots as `item/started` or `item/completed`. Later deltas wait for earlier reads in the same turn. If an item cannot be identified or read, `codes/thread/itemsChanged` requests a single page correction for that turn. Later deltas continue even if a read fails.

The browser merges live items by thread, turn and item ID. On reconnect, each visible thread gets one `thread/turn-page` read to catch up without relying on the watcher to replay missed events. When `codes/thread/activity` reports `idle`, the browser reconciles the visible transcript once. Following an external writer requires no polling, `thread/resume` or `codes/thread/turnChanges` calls.

An external turn can appear as `interrupted` in the latest history page without a completion time. If the page has no active turn and the interruption was not caused by a restart, only external activity confirming the same turn can restore its running state.

### Compatibility RPC: `codes/thread/turnChanges`

If the history page omits a hidden tail item, start with `turn.lastItemId`; otherwise use the last raw item ID or an empty string. Use each response's `lastItemId` as the next `afterItemId`. `refreshItemIds` can name up to 100 items to update in place, such as unfinished tools. Refreshes alone do not advance the cursor. Codex 0.179 supports both storage modes:

- **Paginated history**: Read `thread/items/list` strictly after the anchor and `thread/items/read` for requested updates.
- **Legacy history**: Read only the latest turn with `thread/turns/list` (`limit: 1`, `itemsView: 'full'`) and select changes on the bridge. If the turn differs or the supplied anchor is missing, return no items and keep the cursor.

## State Management

`useDesktopState()` coordinates the following shared state:

### Reactive State

- `projectGroups` / `sourceGroups` — thread list grouped by project
- `selectedThreadId` / `selectedThread` — currently active thread
- `persistedMessagesByThreadId` — loaded messages from server
- `liveAgentMessagesByThreadId` — streaming agent messages
- `liveCommandsByThreadId` / `liveMessageOrderByThreadId` — command output and relative order of live items
- `optimisticUserMessagesByThreadId` / `queuedMessagesByThreadId` — prompts awaiting their user item and prompts awaiting dispatch
- `threadRuntimeById` / `activeTurnIdByThreadId` — per-thread status and the turn targeted by steering
- `availableModelIds` / `selectedModelId` / `selectedReasoningEffort`
- `pendingServerRequestsByThreadId` — approval requests
- `turnSummaryByThreadId` / `turnActivityByThreadId` / `turnErrorByThreadId`
- Loading/sending/interrupting boolean flags

### Persistence (localStorage)

| Key | Data |
|---|---|
| `codex-web-local.thread-read-state.v1` | Per-thread read timestamps |
| `codes.sidebar.activity.v1` | Activity view preference |
| `codes.sidebar.destinations.v1` | Sidebar destination order and pins |
| `codex-web-local.selected-thread-id.v1` | Last selected thread |
| `codex-web-local.project-order.v1` | Custom project ordering |
| `codex-web-local.project-display-name.v1` | Custom project names |
| `codex-web-local.sidebar-collapsed.v1` | Sidebar collapse state |

### Event Processing Pipeline

If the patches in an SSE event or history page exceed 192 KiB, the bridge can replace large file bodies in the browser response with an immutable `diffRef` and line counts. This leaves the underlying turn data unchanged. Opening a file reads that version in chunks of up to 32,768 UTF-16 code units. Closing the preview stops further reads. An expired reference fails rather than returning a different version.

1. The bridge projects browser-visible events and batches adjacent matching deltas (up to 32 ms or 4 KiB of merged text). Large repeated snapshots can travel as `codes/snapshot` followed by `codes/snapshotDelta`.
2. The SSE decoder reconstructs the projected event before distributing it to subscribers. Each connection has its own revision baseline. An invalid delta triggers a reconnect.
3. `startRealtimeSync()` batches text updates by frame. Flush pending text before inserting a local prompt. Match the arriving user item to that position while retaining the surrounding comments and tool calls.
4. Fetch missing data on demand. After an SSE reconnect, reconcile pending requests, queues, the thread list and the active conversation. Reopening the same runtime must not resubmit a turn.

## Routing

| Route | Path | Behavior |
|---|---|---|
| Home | `/` | New thread creation view with folder selector |
| Thread | `/thread/:threadId` | Thread conversation view |
| Plugins | `/plugins` | Plugin directory |
| Skills | `/skills` | Skills directory |
| Redirect | `/new-thread` | Redirects to Home |
| Fallback | `/:pathMatch(.*)*` | Redirects to Home |

Bidirectional sync between `selectedThreadId` state and URL is handled via Vue `watch`ers in `App.vue`.

## Development

### Prerequisites

- Bun >= 1.4.5; run `bun install` in the checkout
- `codex` CLI installed and in PATH

### Scripts

| Command | Description |
|---|---|
| `bun run dev` | Start Vite dev server (port 5173) |
| `bun run build` | Type-check + build frontend |
| `bun run test:unit` | Run Vitest once |
| `bun run typecheck` | Run frontend, server/CLI, and build-config TypeScript checks |
| `bun run typecheck:frontend` | `vue-tsc --noEmit -p tsconfig.app.json` |
| `bun run typecheck:server` | `tsc --noEmit -p tsconfig.server.json` |
| `bun run typecheck:config` | `tsc --noEmit -p tsconfig.node.json` |
| `bun run build:frontend` | `bun run typecheck:frontend && vite build` |
| `bun src/cli/index.ts` | Run the CLI/server directly from TypeScript source |
| `bun run preview` | Preview built assets with Vite; use the Bun CLI for bridge integration checks |

### Dev Mode

`bun run dev` starts Vite under Bun with the same-origin Codex bridge and WebSocket upgrade handler.

### Production Mode

```bash
bun run build
bun src/cli/index.ts
```

The CLI starts an Express server that serves the built frontend from `dist/` and uses the same bridge middleware. Password authentication is enabled by default. When a password is auto-generated, it is written to `$CODEX_HOME/codes-password` with `0600` permissions and startup output prints only that file path.

### Auth (Production)

- Default: auto-generated password saved to `$CODEX_HOME/codes-password` on startup
- Login: POST `/auth/login` with `{ password }` body
- Session: HttpOnly cookie `codex_web_local_token`
- Uses constant-time comparison to prevent timing attacks

## Design Principles

1. **Minimal dependencies**: Reuse existing UI primitives and shared state before adding packages.
2. **Protocol-first**: The UI is designed around the Codex app-server protocol; all features map directly to RPC methods and notifications
3. **Offline-resilient**: localStorage persistence ensures the UI recovers gracefully from disconnections
4. **Reference equality optimization**: Extensive use of identity checks and shallow merging to minimize unnecessary Vue re-renders
5. **Separation of concerns**: Keep shared state in composables, protocol details in the gateway and bridge, and presentation logic in components.
