<div align="center">

<img src="public/icons/app-icon.png" alt="CodeS Plus" width="88" height="88" />

# CodeS Plus

在电脑或手机浏览器里使用本机的 Codex CLI

[项目主页](https://github.com/imzlh/codes-plus) · [快速开始](#快速开始) · [升级内容](#升级内容) · [模型配置](#模型配置) · [开发与测试](#开发与测试) · [MIT](./LICENSE)

</div>

**CodeS Plus** 是 [imzlh](https://github.com/imzlh) 独立维护的 [CodeS](https://github.com/Apricity7117/CodeS) 升级版（fork），非 OpenAI 官方客户端。Web 服务和 `codex app-server` 运行在项目所在的电脑上。你可以从浏览器继续已有会话，查看命令输出和文件变更，也可以在手机上处理审批。

## 快速开始

准备 Git、[Bun](https://bun.sh/)（`>= 1.4.5`）和支持 `app-server` 的 [Codex CLI](https://github.com/openai/codex)。已有 Codex 环境可以直接沿用。要使用 Plus 版，请从本仓库构建：

```bash
git clone https://github.com/imzlh/codes-plus.git
cd codes-plus
bun install --frozen-lockfile
bun run build
bun src/cli/index.ts
```

- **本机使用**：浏览器默认自动打开。服务从 `http://localhost:5900` 开始尝试，端口占用时依次递增，以终端打印的 `Local` 地址为准。
- **手机或局域网使用**：打开终端打印的 `Network` 地址。启动器默认生成 Web 访问密码，登录页需要的密码保存在终端提示的文件中。本机直接访问 `localhost` 通常无需输入密码。
- **Codex 登录**：Web 访问密码与 Codex 账号分开。需要登录时，在设置里操作，或执行 `bun src/cli/index.ts login`。若启动器找不到 `codex`，会尝试通过 npm 安装 `@openai/codex`；也可用 `CODES_CODEX_COMMAND` 指向已安装的 CLI。

## 升级内容

- **按指令查看工作过程**：运行时实时显示进度和工具调用。最终答复完成后，中间文字和工具按用户指令分段折叠。中途追加的指令单独保留，可以只展开这条指令对应的工作。
- **切换模型和权限**：点输入框下方的模型名，直接按名称或 ID 筛选模型。模型支持多档推理强度时，点模型名旁的当前档位（如「高」），用滑块调节。输入法组合输入期间，方向键不会打开模型菜单或改变思考强度。若本轮无法切换，可将消息排到下一轮，或点「按当前设置引导」立即发送。可在「+」旁切换执行权限，在「设置 → 常规 → 权限」中选择 workspace-write 沙箱的网络访问方式，并在对话中处理审批。审批、提问和 MCP 表单随浅色／深色主题显示，主次操作清晰区分。发送失败时保留草稿。
- **管理目标**：输入 `/goal` 回车后填写目标，也可以直接发送 `/goal 整理测试用例`。目标完成后，即使再次提交相同内容也会直接新建，不继承旧预算。只有改换未完成的目标才需要确认。
- **Goal 自动重试**：在「设置 → 常规 → 目标」开启，默认关闭。每次目标请求默认可额外重试 3 次，可选 1–10 次，选 0 关闭。正式答复前遇到临时限流（如 HTTP 429）或网络故障时，CodeS Plus 会逐次延长等待时间，并遵守上游的 `Retry-After` 提示。若目标因此受阻，只有在当前页面启动或恢复的目标才会自动继续。普通对话、手动停止的目标和额度耗尽的情况不会触发重试。设置保存在浏览器中，重试期间请保持页面打开。
- **设置与账户**：从侧栏「设置」统一进入，账户切换、移除和额度也在其中。桌面设置以四周留边的圆角浮窗打开，导航与内容分别滚动；手机使用全屏布局。打开后直接搜索，Ctrl／Cmd+F 可回到搜索框；有查询时先按 Esc 清空，再按一次关闭。执行权限或 Web search 有未保存修改时，切换分区或关闭设置前可选择继续编辑或舍弃更改。保存等待期间也可明确离开，已经发出的修改仍可能保存。右键设置内容可聚焦搜索或关闭窗口，编辑框仍保留文字编辑菜单。
- **自动生成标题**：在 CodeS Plus 新建会话时，如果首条消息含有文字，后台会根据这段文字生成标题。生成期间或失败时显示首条消息预览。手动改名优先，打开旧会话不会触发自动改名。
- **打开项目文件夹**：从侧栏「添加项目」或首页「选择项目」→「选择文件夹」进入。可以筛选或新建文件夹，也可以粘贴绝对路径，按回车浏览或直接点「打开」。在「无项目」下写好文字后，从首页选目录可带上草稿，不会覆盖已有草稿；从侧栏添加项目时，原稿留在「无项目」下。
- **跟进多个会话**：按项目或日期查找会话。点击项目名称收拢或展开其会话；项目行旁的「+」只负责在该目录新建会话。用状态图标辨认运行中、等待审批、已完成和错误。活动视图的「优先事项」包含需要处理的失败会话。手动发消息或恢复目标后，新一轮开始时，旧错误不再覆盖运行状态，侧栏的红色感叹号会变成转圈图标，成功后变成对勾。展开多智能体调用可查看各 Agent 的状态和按 Codex 规则汇总的命令活动。支持重命名、归档和删除。子智能体在独立浮窗中打开，父会话和输入框留在原处。详情返回列表时保留列表位置和对应 Agent；同一页面关闭后重开子会话，保留正文阅读位置。较长的提问表单可在固定标题下滚动到提交按钮。
- **会话分组**：侧栏的「分组」由 Codex app-server 保存，可创建、重命名和删除；从会话菜单将对话移入或移出分组。项目、最近会话和分组间不会重复显示同一对话。
- **侧栏键盘导航**：用 Tab 和 Shift+Tab 在会话列表中前后移动焦点。即使滚动到列表另一端，焦点也会留在原来的会话上。详见[多会话验收](docs/tests/threads-git.md#多会话侧栏)。
- **多会话渲染**：侧栏按可见范围挂载会话，状态、标题和已读更新复用未改变的排序与项目列表。后台会话的正文增量不会刷新当前正文；历史文件变更只在所属回合的补丁改变时重新聚合。相关更新仍需遍历元数据，实际响应时间取决于会话内容与设备。
- **标记已读或未读**：右键点击侧栏或搜索结果中的主会话，选择「标为已读」或「标为未读」，也可在菜单打开时按 `U`。无需切换会话，当前草稿会保留。若状态已变，请重新打开菜单再操作。打开未读会话会自动标为已读；若指定的未读回合尚未载入，则保留未读。子会话、归档会话和服务端未提供已读状态的会话不显示此选项。
- **导出聊天**：在侧栏右键导出其他会话，当前页面和草稿会保留，未读会话也保持未读。导出会按页补齐历史、工具输出和图片。切换会话或重新导出会取消上一次下载。
- **引用和请求修改**：有可用输入框时，右键引用消息或在文件差异中请求修改，内容会追加到草稿。等待审批或回答问题时，这两项暂时隐藏，仍可复制文字和路径。
- **停止与继续**：在普通会话中点「停止」，已显示的部分回复和追加指令会留在原处。确认中断后，未完成的命令、普通工具和文件编辑显示中断，已有输出保留；子 Agent 按自身状态显示。输入框为空时，点暂停图标「继续对话」即可继续。只要最后一轮仍是你停止的那一轮，刷新原标签页后也能继续。Web 服务只临时缓存未完成的回复，服务重启或缓存清除后以 Codex 保存的历史为准。
- **查看文件变更**：运行和自动重连时，变更摘要固定在输入框上方。回合结束后，答复下方用一行显示文件名或文件数和增删行数。点摘要查看这一轮的改动，点「撤销」只撤销文件改动，保留对话记录。
- **自动重连与重试**：只显示最新一次重试，展开可查看上游提供的 HTTP 状态码、错误类型和请求 ID。重放旧文字、计划或动作，或子 Agent 仅更新为「已完成」时，父会话仍显示重连提示。同一轮助手恢复输出、调用新工具或出现「已恢复」等新动作时，提示消失，断线后补读到这些进展也一样。展开工作过程仍能查看此前的说明和命令输出。导出的 Markdown 不含临时重试记录。最终失败仍保留详情和可用操作。最后一轮因模型容量不足而失败时，点「重试」可编辑原提问，确认后再发送。
- **Goal 自动重试状态**：等待重试时只显示一条进度。服务端确认同一目标的原生续跑已经开始后，临时收起对应旧错误，本轮的过程文字、工具输出和停止按钮照常显示。更早回合的重连通知再次到达时，已收起的错误不会重新出现。恢复成功不留下旧错误；同一条已确认的重试链耗尽时只保留最后一次失败，并可展开查看各次诊断。其他独立失败仍保留，来源缺失或有冲突时保留原错误。
- **重试显示同步**：运行中的临时状态只保存在内存中，通过现有增量事件和首次历史分页同步；取消或转入无关任务后，尚未确认恢复的旧错误重新显示。完成后的恢复关联由服务端保存，刷新、换浏览器或重启 Web 后读取历史仍可恢复。同步只传回合标识和状态，不传内部上下文，也不增加轮询、额外历史请求或新的重试。
- **工具活动细节**：已完成的命令行显示执行耗时。展开 Agent 活动组时才读取轻量命令摘要，服务端只返回回合标识和计数，不传输命令、输出或文件补丁。
- **网页操作**：折叠摘要区分网络搜索、打开网页和页内查找。展开可查看全部搜索词、完整网址或页内查找词，右键可复制相应内容。用网址作为搜索词时，仍显示为搜索。
- **从历史消息继续**：在助手回复下方，点「复制回复」旁的「从此分叉」，新会话会保留截至这一回合的历史，原会话不变。要修改重发自己的消息，点「复制消息」旁的「编辑此消息」。
- **右键操作**：消息、选区、代码和链接的菜单会组合目标与所属消息的操作；可将公开消息文字或选区引用到输入框，保留已有草稿且不会自动发送。工具输出可在右侧圆角浮窗查看，完整历史输出只在点开后读取；多智能体卡片可直接打开对应 Agent。文件变更与 diff 提供查看改动、复制选中行和路径、打开文件、换行及展开/收起操作，也可将所选改动要求带入输入框。侧栏空白处可新建会话、添加项目、创建分组及切换视图和排序；移动会话时可同时新建分组。会话菜单可在不切走当前会话的情况下复制公开内容为 Markdown，历史按页读取，不复制内部思考或大型工具输出。输入框右键粘贴沿用快捷键粘贴处理：图片继续显示上传进度，达到 2,000 字符的普通文本转为附件，长 `/goal` 文本仍留在输入框；编辑已发送消息时，右键粘贴图片沿用键盘图片粘贴的压缩与上传流程。菜单内可键入操作名称定位，重复首字母循环，PageUp／PageDown 跳到首尾可用项。菜单打开后若草稿或选区已更新，旧的剪切、复制和粘贴操作会失效，保留新内容与选区。编辑框的撤销、重做、剪切、复制、粘贴和全选保留平台快捷键。
- **阅读长对话**：贴底时跟随新内容，主动向上阅读后保留当前位置，新消息、引导和历史加载不会打断阅读。主动向下回到底部或点击「跳到最新」后恢复跟随。空闲时可平滑回到最新，运行中或开启减少动态效果时立即定位。同一页面内收起工具或切换会话后返回，保留工具输出的页码和阅读位置。回复继续输出或改写末句时，已选中的未改动前文仍可复制。对话够长且历史完整时，悬停左侧消息刻度可预览提问和最新回复，聚焦刻度后按 ↑／↓ 选择提问，按 Enter 跳转。
- **查看大日志**：展开已完成的命令时自动读取完整输出，长输出按页显示，避免一次将全文放入页面。页码与阅读位置在收起重开后保留；运行中的命令完成后，原本跟随底部的视图进入末页，上翻的读者保留阅读位置。右键或浮窗中的复制仍使用全文。分页限制的是页面文本量，单项完整读取的响应和内存仍随输出大小增长。
- **上传和生成图片**：上传时显示进度，可取消或重试。浏览器会尝试将静态 PNG、JPEG、BMP 转为 WebP，仅在体积更小时采用。使用 Codex 原生图片生成或受支持的生图工具时，可在调用位置查看进度、失败或中断状态，并预览返回的图片；预览链接失效后可重新读取当前回合的图片。
- **查看已发送的附件**：点击图片缩略图或文件卡片，在右侧浮窗预览。用左右方向键切换同一条消息的附件，点击图片缩放，按 Esc 返回对话。仅浏览、切图和缩放时不为剪贴板预取整图；右键复制失败时在对应附件内提示，重试成功后清除。长文本仅预览前 64 KB，可下载完整文件。
- **增量更新**：页面共用一条 SSE 连接接收更新，通过 WebSocket 发送 JSON-RPC 请求。流式答复结束时，优先复用已传输的正文。若最终答复有改动且只传差异更省流量，就只发送改动部分。历史会话分页加载，图片附件和大段工具输出按需读取。打开由终端等其他客户端运行的会话时，可以跟随其进度；已有写入方时界面会切换为只读。
- **流量诊断**：需要排查应用层流量时，可设置 `CODES_API_PERF_LOGGING=1`。SSE 每 60 秒和连接关闭时记录窗口字节数、单秒峰值，并按已知通知类别统计；WebSocket JSON-RPC 按方法分类，本地图片按 MIME 类型分类，并报告完成/中止情况。长工具结果及文件补丁按需读取。日志写入 `$CODEX_HOME/codes-api-perf.log`（权限 `0600`，最多保留当前文件和一个 1 MiB 备份），不包含消息正文、图片、RPC 参数/结果、会话 ID、文件路径、IP 或其他 payload。默认关闭。统计的是代理、TLS、TCP 前的应用字节，并不等于网卡或反向代理的计数；要核对网络总流量仍须查主机或代理指标。
- **低带宽验收**：先 `bun run build`，再用 `bun run profile:sse-low-bandwidth` 运行本机 Chromium 限速测试。临时服务向构建好的界面推送 3 分钟模拟消息，核对正文、草稿和 SSE 流量。无需启动 Codex 或调用模型。详见[验收步骤](docs/tests/threads-git.md#限速与重连)。
- **长对话 SSE 性能**：先构建前端，再运行 `bun run profile:sse-long-history`。脚本比较 100 轮、200 条历史全部挂载、脱离底部跟随且工具输出折叠时的空闲心跳与计划 10 Hz 流式更新，核对标准运行生命周期和消息完整性。默认 ABBA 三组、约 18 分钟，记录构建身份、整字段输入操作、长任务窗口耗时、rAF 间隔、SSE 字节和实际发送／接收节奏；整字段操作不等于单键延迟。可用 `CODES_SSE_LONG_HISTORY_DIST` 指定独立且测试期间不变的构建目录，使用 `CODES_SSE_LONG_HISTORY_BLOCKS=1 CODES_SSE_LONG_HISTORY_WARMUP_MS=1000 CODES_SSE_LONG_HISTORY_DURATION_MS=5000` 做短时完整性冒烟。测量期间意外断流或重连会使当前轮失败，并保留已完成结果与失败原因；`*.checkpoint.json` 只是进度和排错记录，验收须看最终报告。仅连接回环模拟服务，短测不能当作正式性能验收。详见[长历史 A/B 验收](docs/tests/threads-git.md#长历史-sse-ab)。

## 界面预览

同一段示例会话：[桌面端](./docs/screenshots/plus-desktop.png)只展开了追加指令的工作过程，[手机端](./docs/screenshots/plus-mobile.png)收起了两段过程，仍可查看最终答复和文件变更。

<p align="center">
  <img src="./docs/screenshots/plus-desktop.png" alt="CodeS Plus 深色桌面界面，展开第二段工作过程，显示文件编辑和测试命令" width="74%" />
  <img src="./docs/screenshots/plus-mobile.png" alt="CodeS Plus 浅色手机界面，两段工作过程均已收起，最终答复和文件变更仍然可见" width="24%" />
</p>

## 启动选项

在仓库根目录运行 `bun src/cli/index.ts [项目目录] [选项]`。指定项目目录会把它添加到 Codex 项目列表并启动 Web 服务。只想添加目录时，使用 `--open-project`。

```bash
# 在无桌面的主机上启动，指定项目和端口
bun src/cli/index.ts /path/to/project --port 5999 --no-open

# 仅允许本机访问，限制写入范围为工作区，按需审批
CODES_HOST=127.0.0.1 bun src/cli/index.ts --sandbox-mode workspace-write --approval-policy on-request

# 查看所有参数和子命令
bun src/cli/index.ts --help
```

| 选项 | 作用 |
| --- | --- |
| `-p, --port <端口>` | 指定起始监听端口，默认 `5900` |
| `--password <密码>` / `--no-password` | 指定 Web 访问密码，或关闭密码保护 |
| `--no-open` | 启动时不自动打开浏览器 |
| `--no-login` | 跳过启动时的 Codex 登录状态检查 |
| `--open-project <目录>` | 添加项目后退出，不启动 Web 服务 |
| `--sandbox-mode <模式>` | `read-only`、`workspace-write` 或 `danger-full-access` |
| `--approval-policy <策略>` | `untrusted`、`on-failure`、`on-request` 或 `never` |

常用环境变量及[默认配置](./configs/runtime_defaults.json)：

| 变量 | 用途 | 默认值 |
| --- | --- | --- |
| `CODES_HOST` | Web 服务监听地址 | `0.0.0.0` |
| `CODES_SANDBOX_MODE` | 启动 Codex 时的沙盒模式 | `danger-full-access` |
| `CODES_APPROVAL_POLICY` | 启动 Codex 时的审批策略 | `never` |
| `CODES_CODEX_COMMAND` | Codex CLI 路径 | 自动探测 |
| `CODES_RG_COMMAND` | ripgrep 路径 | 自动探测 |
| `CODES_TERMINAL_COMMAND` | 打开外部终端的命令模板，`{dir}` 表示目录 | 按平台选择 |
| `CODES_API_PERF_LOGGING` | 记录 SSE、WebSocket 和本地图片的应用层流量汇总，以及 API 慢请求诊断 | `false` |
| `CODEX_HOME` | Codex 状态、登录信息、模型目录和 Web 密码的存放目录 | `~/.codex` |

## 更新与重启

在 Linux 或 macOS 上通过 Bun 启动时，CodeS Plus 默认用独立后台进程托管 Codex。在 Web 进程中按 Ctrl+C 或向其发送 `SIGINT`、`SIGTERM` 后，服务会关闭事件流，最多等待 5 秒让已接收的请求完成。原来的 Codex 回合仍可在后台执行，遇到审批会等待你处理。

更新源码后，回到**原启动目录**，使用**相同的 `CODEX_HOME`** 和原启动参数：

```bash
bun install --frozen-lockfile
bun run build
bun src/cli/index.ts
```

打开原会话即可接收后续输出并处理待审批请求，无需重发原消息。重启 Web 服务不会替换后台的 Codex 进程。要切换 Codex 版本或让新的启动配置生效，请等运行中的回合和待处理请求结束，再到设置中选择「重启 Codex CLI」。

Windows、显式设置 `CODES_DISABLE_APP_SERVER_KEEPER=1`，或同时终止后台进程（例如销毁容器）时，以上后台续跑机制不生效。

## 模型配置

模型菜单合并 Codex 返回的模型、当前服务商可发现的模型和自定义目录。若 Codex 配置中当前服务商的 `wire_api` 为 `responses` 且提供了 `base_url`，CodeS Plus 会尝试从其 `/models` 接口获取模型列表。

要补充未自动发现的模型、修改显示名称或调整顺序，可编辑 `~/.codex/codes-model-catalog.json`（设置 `CODEX_HOME` 时使用该目录）。将下面的 `example-model` 替换为服务商实际支持的模型 ID，并按其能力设置思考档位：

```json
{
  "defaultModel": "example-model",
  "defaultReasoningEffort": "medium",
  "models": [
    {
      "id": "example-model",
      "label": "示例模型",
      "reasoningEfforts": ["low", "medium", "high"],
      "defaultReasoningEffort": "medium"
    }
  ],
  "order": ["example-model"]
}
```

顶层 `defaultModel` 和 `defaultReasoningEffort` 指定默认模型与思考强度。单个模型可用 `label` 改名，或用 `hidden: true` 隐藏；`order` 中的模型优先显示。保存后界面会自动刷新目录。目录只影响模型选择，服务商地址和认证仍由 Codex 配置管理。

## 开发与测试

前端使用 Vue 3、Vue Router、Tailwind CSS 和 Vite；Bun 直接运行 TypeScript 服务端，HTTP 和 WebSocket 分别由 Express 和 ws 处理。

```bash
# 启动本机开发服务，支持热更新和 Codex 连接
CODES_VITE_DEV_HOST=127.0.0.1 bun run dev

bun run typecheck  # 检查前端、服务端和构建配置
bun run test:unit  # 运行 Vitest 单元测试
bun test scripts/profile-sse-long-history.lifecycle.test.cjs # 用合成页面检查性能脚本的错误判定、清理和结果稳定性
bun run test:settings-context-menu # 隔离检查真实设置与账户组件的右键操作
bun scripts/test-settings-navigation-browser.mjs # 检查未保存设置、离开确认和迟到回执
bun scripts/test-pending-request-browser.mjs # 检查明暗主题下的审批、提问与 MCP 表单
bun scripts/test-agent-panel-browser.mjs # 检查子智能体浮窗滚动、列表返回与焦点
bun scripts/upload-bandwidth-browser-check.mjs # 在 1 Mbps 下检查图片转 WebP、上传进度、失败重试和取消
bun run build      # 类型检查后生成 dist/ 和预压缩的静态资源
bun scripts/test-composer-integration-browser.mjs dist # 检查完整界面的目标、草稿、停止恢复、模型压缩和侧栏已读标记
bun run test:goal-retry dist # 检查重试成功后的错误清理、重载与最终失败保留
```

开发服务默认端口是 `5173`，可用 `CODES_VITE_DEV_PORT` 修改。开发服务不使用生产 CLI 的密码登录流程。

上述两项完整界面回归使用本机模拟 RPC／SSE 和独立浏览器，不调用真实模型服务。Web 进程重启验收另需冻结构建及对应源码清单，运行方式见[CLI 与后台续跑测试](./docs/tests/cli-runtime.md#bun-cli-重启时保留回合)。

[项目结构](./PROJECT_SPEC.md) · [CLI 与后台续跑测试](./docs/tests/cli-runtime.md) · [会话和 Git 测试](./docs/tests/threads-git.md) · [界面回归测试](./docs/tests/ui-regressions.md)

## 维护者、来源与许可

[CodeS Plus](https://github.com/imzlh/codes-plus) 由 [imzlh](https://github.com/imzlh) 维护，直接上游是 [Apricity7117/CodeS](https://github.com/Apricity7117/CodeS)。

CodeS 基于 Pavel Voronin 和 Igor Levochkin 开发的 [friuns2/codex-mobile](https://github.com/friuns2/codex-mobile)。CodeS Plus 沿用 [MIT 许可证](./LICENSE)，保留原项目的版权声明。
