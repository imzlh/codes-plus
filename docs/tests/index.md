# 测试文档索引

本目录按当前产品范围拆分手动回归和功能验证步骤。新增测试时优先放入最相关的分卷；如果一个变更跨多个领域，只在主验证领域写完整步骤，并在相关分卷补充交叉验证说明。

## 分卷

- [CLI 与运行时](./cli-runtime.md)：从源码构建、本地启动、局域网访问、开发服务、转写后端和后台续跑。
- [本地 Skills](./skills.md)：Skills Hub、composer skill picker、本地 `SKILL.md` 读取和用户 skill 卸载保护。
- [线程、Git 与工作树](./threads-git.md)：线程加载、项目、新线程、队列、Git/worktree、changed files、回滚和 review。
- [模型与账号](./providers-accounts.md)：Codex 账号、模型列表、per-thread 模型选择和配额。
- [通用 UI 回归](./ui-regressions.md)：布局、主题、消息折叠、工具和子智能体、图片生成、输入框、目标和设置。

## 章节索引

### CLI 与运行时

- [从源码构建](./cli-runtime.md#从源码构建)
- [本地 CLI 启动](./cli-runtime.md#本地-cli-启动)
- [局域网访问与密码](./cli-runtime.md#局域网访问与密码)
- [Dev 脚本](./cli-runtime.md#dev-脚本)
- [语音转写后端](./cli-runtime.md#语音转写后端)
- [Bun CLI 重启时保留回合](./cli-runtime.md#bun-cli-重启时保留回合)

### 本地 Skills

- [Skills Hub 本地列表](./skills.md#skills-hub-本地列表)
- [Composer Skill Picker](./skills.md#composer-skill-picker)
- [用户 Skill 卸载保护](./skills.md#用户-skill-卸载保护)
- [Try Skill](./skills.md#try-skill)

### 线程、Git 与工作树

- [线程列表与打开](./threads-git.md#线程列表与打开)
- [外部 TUI 会话增量](./threads-git.md#外部-tui-会话增量)
- [新线程与项目选择](./threads-git.md#新线程与项目选择)
- [自动标题与改名](./threads-git.md#自动标题与改名)
- [消息队列与停止](./threads-git.md#消息队列与停止)
- [排队图文与多标签页](./threads-git.md#排队图文与多标签页)
- [限速与重连](./threads-git.md#限速与重连)
- [历史工具输出与导出](./threads-git.md#历史工具输出与导出)
- [大补丁按需读取](./threads-git.md#大补丁按需读取)
- [Git 分支与 Worktree](./threads-git.md#git-分支与-worktree)
- [回合变更与撤销](./threads-git.md#回合变更与撤销)
- [回滚与 Review](./threads-git.md#回滚与-review)
- [线程菜单](./threads-git.md#线程菜单)

### 模型与账号

- [Codex 账号面板](./providers-accounts.md#codex-账号面板)
- [模型列表](./providers-accounts.md#模型列表)
- [Per-thread 模型选择](./providers-accounts.md#per-thread-模型选择)
- [配额与不可用账号](./providers-accounts.md#配额与不可用账号)

### 通用 UI 回归

- [布局与主题](./ui-regressions.md#布局与主题)
- [悬浮提示](./ui-regressions.md#悬浮提示)
- [侧栏视图和更多菜单](./ui-regressions.md#侧栏视图和更多菜单)
- [会话滚动与消息定位](./ui-regressions.md#会话滚动与消息定位)
- [消息与工具组](./ui-regressions.md#消息与工具组)
- [会话详情与子智能体浮窗](./ui-regressions.md#会话详情与子智能体浮窗)
- [Markdown 与代码块](./ui-regressions.md#markdown-与代码块)
- [Plan 卡片](./ui-regressions.md#plan-卡片)
- [图片、文件和本地浏览](./ui-regressions.md#图片文件和本地浏览)
- [图片生成](./ui-regressions.md#图片生成)
- [Composer 交互](./ui-regressions.md#composer-交互)
- [手动压缩上下文](./ui-regressions.md#手动压缩上下文)
- [目标输入与权限确认](./ui-regressions.md#目标输入与权限确认)
- [目标预算与继续](./ui-regressions.md#目标预算与继续)
- [Codex Desktop 设置与工作区入口](./ui-regressions.md#codex-desktop-设置与工作区入口)
