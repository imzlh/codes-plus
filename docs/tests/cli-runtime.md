# CLI 与运行时

本分卷覆盖本地或局域网浏览器使用 CodeS Plus 的核心启动链路。公网转发、内置命令行面板和第三方模型代理不属于当前范围。

## 从源码构建

在空目录中使用 Git 和 Bun 1.4.5 或更高版本执行：

```bash
git clone https://github.com/imzlh/codes-plus.git
cd codes-plus
bun install --frozen-lockfile
bun run build
bun src/cli/index.ts --help
```

确认安装没有修改 `bun.lock`，类型检查通过，构建生成 `dist/index.html` 和对应的静态资源。帮助页应显示 `codes` 命令及 CodeS Plus 说明。后续启动测试在这个目录中进行，使用支持 `app-server` 的 Codex CLI。

## 本地 CLI 启动

### 步骤

1. 启动：`bun src/cli/index.ts --no-open --no-login --port 5998 --password TEST_SECRET_SHOULD_NOT_PRINT`。
2. 打开 `http://127.0.0.1:5998`。
3. 停止进程。

### 期望

- 启动日志包含 localhost URL 和 LAN URL。
- 日志不打印明文密码。
- `--help` 中不存在已删除的联网参数。

## 局域网访问与密码

### 步骤

1. 在主机启动：`bun src/cli/index.ts --no-open --port 5900`。
2. 从同一局域网设备访问启动日志里的 `Network` 地址。
3. 在主机上打开启动日志提示的密码文件，将文件中的密码输入登录页。

### 期望

- 局域网设备可打开 UI。
- 未认证请求会进入登录页或密码流程。
- 本机访问不需要任何公网转发进程。

## Dev 脚本

### 步骤

1. 运行 `bun run dev`。
2. 打开 Vite URL。
3. 不设置 sandbox/approval 环境变量时，运行时配置回落到 `src/config/env.ts` 的 `PROJECT_DEFAULTS`。

### 期望

- 前端可正常加载。
- 默认运行时配置与 `src/config/env.ts` 的 `PROJECT_DEFAULTS` 一致。
- Vite 不允许已删除公网转发功能的专用 host。

## 语音转写后端

### 步骤

1. 运行 `bun run build`。
2. 执行 `bun scripts/test-whisper-backend.mjs`。

### 期望

- 测试脚本能启动本地 CLI 源码。
- `/codex-api/transcribe` 返回非空文本。
- 脚本不依赖已删除的联网参数。

## Bun CLI 重启时保留回合

在 Linux 或 macOS 的临时工作区运行 Bun CLI。使用独立的 `CODEX_HOME`，通过 `CODES_CODEX_COMMAND` 指向可控制审批时机、记录 RPC 和进程 PID 的模拟 Codex。

完整 App 的自动验收先将 `BUILD_DIR` 设为已冻结的真实构建目录，`READY_MANIFEST` 设为对应清单，`ARTIFACT_DIR` 设为本次结果目录，再执行：

```bash
CODES_WEB_RESTART_MANIFEST="$READY_MANIFEST" \
CODES_WEB_RESTART_REPORT="$ARTIFACT_DIR/report.json" \
CODES_WEB_RESTART_REPORT_MD="$ARTIFACT_DIR/report.md" \
CODES_WEB_RESTART_ARTIFACTS="$ARTIFACT_DIR" \
bun scripts/test-web-restart-browser.mjs "$BUILD_DIR"
```

这项检查不接受只有普通 `dist/` 的未关联构建。清单的 `stage`、`htmlSha256` 和 `candidateFiles` 须匹配全部构建文件，并通过 `sourceManifest` 指向含 `files` 哈希映射的源码清单，与当前 `src/` 完全对应。若构建目录以 `-candidate` 结尾，可省略 `CODES_WEB_RESTART_MANIFEST`，脚本读取同目录下对应的 `-ready.json`。

脚本使用真实 Bun CLI 和编译后的 App，在临时目录中设置独立的 `HOME`、`CODEX_HOME` 与受控 `PATH`，只连接合成 Codex 进程。它两次替换所属的 Web 进程，验证原浏览器文档不刷新、keeper／Codex PID 和运行实例不变、断线输出及审批不重复、最终状态完成，并清理所属进程；不操作正在使用的服务或账户。当前通过记录来自 Linux，macOS 仍需单独运行。

第一次 Web 断线与重连期间，多行草稿和跨行反向选区均须保留。审批完成后输入框重新挂载时，若仍在同一会话且草稿完全一致，须恢复断线前的选区起止位置和方向（`backward`）。

### 步骤

1. 启动 `bun src/cli/index.ts --no-open --no-login`，用浏览器连接 `/codex-api/events?projection=1&deferDiff=1&reuseText=2`。提交一次消息，记录 keeper 和 Codex PID、SSE `ready` 的 `runtimeId`、线程 ID 和回合 ID。
2. 收到首段回复后向 Web 进程发送 `SIGTERM`。保持原标签页打开，等 Web 退出后让模拟 Codex 发送一条文本增量和一项审批请求。
3. 从原目录用相同的 `CODEX_HOME` 和端口重启 CodeS。先让 SSE 重连，再通过 `/codex-api/rpc` WebSocket 调用 `codes/serverRequests/pending`。另测 Web 先接入 keeper、SSE 晚 4 秒接入的两种情形：一轮在退出前留一条排队消息；另一轮队列为空，SSE 接入前只查询一次待审批列表。
4. 恢复审批后，在同一 Web 进程再连一条 SSE，收到 `ready` 后关闭新连接。尝试在设置里重启 Codex CLI；移除测试队列项，先用错误的 `runtimeId` 回应审批，再在原页面批准，等待 `turn/completed` 后重复回应同一审批。
5. 空闲后再重启 Codex CLI。用 `SIGINT` 重测，这次在退出前发出审批，重连时先读取待审批列表。

### 期望

- Web 进程关闭 SSE，最多等待 5 秒让已接收的 HTTP 请求完成。重连后 keeper 和 Codex PID、`runtimeId` 均不变，原页面不刷新，首段回复保留。
- 原标签页的 SSE 重连后先收到 `ready`。在缓冲限额内，未完成的助手消息按原顺序补齐断线期间的文本，再接上实时增量。每段文本只拼接一次，之后新建的 SSE 不再回放这段文本。
- 若 SSE 订阅触发 Web 接入 keeper，原标签页会收到一次 `server/request`。若排队消息处理或待审批查询先触发接入，Web 已收到的审批通知不会在 SSE 连接后重放，页面通过 `codes/serverRequests/pending` 恢复审批。
- 无论审批在退出前还是断线期间发出，重启后首次查询待审批列表只返回原请求，页面只显示一项审批。
- `codes/serverRequests/respond` 只接受一次匹配原请求 ID 和 `runtimeId` 的答复；错误运行时和重复答复均被拒绝，批准后待审批列表为空。每轮只有一次 `turn/start` 和一次 `turn/completed`，线程 ID 和回合 ID 与提交时一致。
- 有运行回合或待处理请求时，设置中的重启操作被拒绝；空闲后重启才会更换 Codex PID。
