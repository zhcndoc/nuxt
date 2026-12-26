# Nuxi layer

Everything for the Nuxi assistant on nuxt.com lives here.

```text
layers/nuxi/
├── agent/          # Eve runtime (channels, tools, hooks) — deployed as the `eve` Vercel service
├── app/            # Chat UI (panel, dashboard, composables)
├── server/         # Nuxt APIs + internal routes the agent calls over HTTP
└── shared/         # Types and utils shared by app + server
```

## Boundaries

| Layer | Runs in | Talks to |
|-------|---------|----------|
| `agent/` | Eve (`eve dev` / Vercel `eve` service) | Nuxt via `/api/internal/*` (`INTERNAL_API_SECRET`) |
| `server/api/internal/*` | Nuxt Nitro | DB, GitHub, content — never exposed publicly |
| `server/api/chats/*`, `agent/*` | Nuxt Nitro | Browser (session auth) |
| `app/` | Browser | Nuxt APIs + Eve transport (`/_eve_internal/eve`) |

The agent never imports Nuxt server code directly. Shared logic that both sides need either lives in `shared/` (app + server) or is exposed through an internal API route.

## Config

`eve.eveRoot` points Eve at this layer so `agent/` is discovered at `layers/nuxi/agent/`. The layer includes a minimal `package.json` (Eve project marker for nested layout discovery, with `eve build` for the agent service). On Vercel, the root `eve/nuxt` module emits the dual `web` + `eve` services into `.vercel/output` during `nuxt build` — no hand-maintained root `vercel.json` is required.

## Discord channel

`agent/channels/discord.ts` wires Nuxi into Discord through eve's Chat SDK channel (`eve/channels/chat-sdk` + `@chat-adapter/discord`), so it behaves like Slack: **@mention Nuxi** in an allowed channel, it subscribes to the conversation, renames the thread after your message, and answers **in a thread**; follow-up messages in that thread continue the same eve session without re-mentioning. Channels listed under `discord.channels.autoRespond` skip the `@mention` requirement entirely — see [Auto-respond channels](#auto-respond-channels-no-mention) below.

How messages arrive: Discord does not push messages to HTTP webhooks like Slack. `agent/schedules/discord-gateway.ts` restarts a Gateway WebSocket listener every 4 minutes (270s duration, overlapping windows) that forwards events to the channel webhook at `/eve/v1/discord`. Inbound dedupe across overlapping listeners and thread subscriptions rely on the Chat SDK state adapter — **Redis (`REDIS_URL`) is required in production**; local dev falls back to in-memory state.

### One-time setup

1. **Create the application** in the [Developer Portal](https://discord.com/developers/applications) — ideally one app for preview/dev and one for prod, mirroring `slack/nuxi-preview` / `slack/nuxi`.
   - **General Information** tab: copy the **Application ID** and **Public Key**.
   - **Bot** tab: click **Reset Token** and copy the **bot token** (shown once). Under **Privileged Gateway Intents**, enable **Message Content Intent** (required to read @mentions and thread replies).
2. **Set the env vars** on the **eve** service (`vercel env`, also listed in `.env.example`):
   - `DISCORD_BOT_TOKEN` — Gateway connection + posting messages
   - `DISCORD_PUBLIC_KEY` — verifies inbound interaction signatures (HITL buttons, PING)
   - `DISCORD_APPLICATION_ID` — interaction responses
   - `REDIS_URL` — Chat SDK state adapter (subscriptions, dedupe, locks); memory fallback in dev
   - `DISCORD_GATEWAY_WEBHOOK_URL` — optional override for the Gateway forward target; defaults to `https://$VERCEL_URL/eve/v1/discord` (so previews forward to themselves), falling back to `$VERCEL_PROJECT_PRODUCTION_URL` when `VERCEL_URL` is unset
3. **Set `discord.channels`** in Global Config (`GLOBAL_CONFIG`, see `.env.example` and `agent/lib/discord/access.ts`) — editable from the Vercel dashboard with no redeploy:

   ```json
   "discord": {
     "channels": {
       "admin": ["1234567890123456"],
       "public": ["6543210987654321"],
       "autoRespond": ["1111111111111111"]
     }
   }
   ```

   `admin` channels dispatch with full admin mode (`agent/lib/identity/admin-mode.ts`); `public` and `autoRespond` channels dispatch with the public toolset only. A channel absent from all three is silently ignored. **Unset or empty means deny everywhere.** (Get an id via right-click on the channel → **Copy Channel ID**, with Developer Mode enabled.)
4. **Invite the app to the server**: **OAuth2 → URL Generator**, scopes `bot` + `applications.commands`. Bot permissions: **View Channels**, **Send Messages**, **Create Public Threads**, **Send Messages in Threads**, **Manage Threads** (renames threads after the mention text), **Read Message History**, **Add Reactions**.
5. **Set the Interactions Endpoint URL** (General Information tab) to `https://<eve-service>/eve/v1/discord` — used for HITL button clicks and Discord's verification PING. Deploy the eve service with the env vars set **first**: Discord validates the endpoint when you save.
6. No slash command to register — the bot is mention-driven.

### Test locally

1. `pnpm dev:nuxi`, then start a Gateway listener manually: `curl -X POST http://localhost:3000/eve/v1/dev/schedules/discord-gateway` (re-run every ~4 minutes, or rely on eve's dev scheduler).
2. @mention the bot in an allowed channel of the dev server — it should answer in a thread. For HITL buttons, the interactions endpoint additionally needs a public tunnel (e.g. `cloudflared tunnel --url http://localhost:3000`).

### Test on preview

Eve cron schedules only run on the **production** deployment, so on a preview the Gateway listener never starts by itself — @mentions will be silently ignored until you start one:

```sh
curl -X POST "https://<preview-url>/eve/v1/ops/discord-gateway/trigger" \
  -H "Authorization: Bearer $INTERNAL_API_SECRET"
# -> { "started": true, "webhookUrl": "https://<preview-url>/eve/v1/discord" }
```

Each call opens one 270s listener window — re-run it while testing. The preview also needs the `DISCORD_*` env vars (and ideally `REDIS_URL`) available to the preview environment. Preview and production share the same `GLOBAL_CONFIG` store, so `discord.channels` applies to both.

Dispatch is restricted to channels listed under `discord.channels.admin`, `.public`, or `.autoRespond`; only `admin` channels get **admin mode** (`isAdminMode` — see `agent/lib/identity/admin-mode.ts`). Keep `admin` limited to trusted team channels; use `public` for channels where Nuxi should answer without the admin toolset. The rate-limit hook applies per Discord user id.

### Auto-respond channels (no `@mention`)

`discord.channels.autoRespond` answers every message in a channel with no `@mention` needed — e.g. a Discord **Forum channel** used as a support forum (each "New Post" is its own thread, like Kapa in a help forum). Wired via `bot.onNewMessage(/[\s\S]*/, …)` in `agent/channels/discord.ts`, which the Chat SDK routes to only for messages that are not an `@mention` and not already in a subscribed thread — no double dispatch with `onNewMention`. `@chat-adapter/discord` already resolves a Forum post's thread to its parent channel id before Nuxi ever sees it, so listing the Forum channel's own id here covers every post, present and future — no per-post configuration. The bot never renames the thread here (a Forum post already has its own title, unlike the mention flow's ad-hoc thread).

## 来自 Slack 和 Discord 的拉取请求 {#pull-requests-from-slack-and-discord}

有人在 Slack 或管理员 Discord 频道给 Nuxi 下达与 nuxt.com 有关的编码任务时，例如修复、功能开发、内容更新或代码疑问，Nuxi 会把任务交给 `coder` 子代理（`agent/subagents/coder/`）。`coder` 是使用 Claude Opus 5.5 的编码代理，通过拉取请求交付变更。它挂载 [`@github-tools/eve-extension`](https://github-tools.com/integrations/eve)，启用 `pr-author` 和 `ci-ops` 预设中的开启拉取请求和只读 CI 诊断功能。它将仓库克隆到独立沙盒，在沙盒中修改和运行代码，将结果提交到一个新的 `nuxi/*` 分支，完成后开启拉取请求并回复链接。若要求处理已开启的拉取请求，例如与基线分支发生冲突的依赖更新，它会将提交写到该拉取请求的分支中。代理不会执行合并。

- **适用范围**。除 Slack、`discord.channels.admin` 中的频道以及用 `NUXI_CLI_ADMIN=1` 运行的 `pnpm nuxi` 外，`coder` 的 `agent.ts` 返回 `null`。因此，网页聊天、公开 Discord 频道和计划任务无法使用它及其工具。根 agent 在 `agent/lib/github.ts` 中使用 `githubToolsApproval` 作为 `approval` 策略，该策略也适用于子代理，会拒绝在其他位置调用任何 `github__*` 工具。
- **授权范围：** `coder` 可以写入安装了 `nuxi-code` App 的任何仓库；任务未指定仓库时，默认使用 `nuxt/nuxt.com`（`agent/lib/github.ts` 中的 `DEFAULT_REPOSITORY`）。每次写入都使用通过该 App 签发的令牌，GitHub 会拒绝其他写入。`publish_media` 使用个人访问令牌上传，因此会自行检查 App 的安装状态。参见 [让 Nuxi 支持更多仓库](#open-nuxi-to-more-repositories)。
- **批准：** 提交到新的 `nuxi/*` 分支、开启拉取请求以及发布 PR 制品（`publishPullRequestArtifact`）都无需征询批准：这些操作无需改动其他人的代码，最终由人在 GitHub 上审核和合并。稍后提交到该 `nuxi/*` 分支或编辑对应的拉取请求也无需批准：`coder` 是为此任务创建分支的人，而请求者刚刚要求进行改动。提交到其他任何已经开启拉取请求的分支（例如他人的依赖更新）时，会通过对话线程中的 **批准** 和 **拒绝** 按钮征询原请求者（`agent/lib/github.ts` 中的 `githubToolsApproval`）。对于来自其他分支或 fork 的拉取请求，`updatePullRequest` 同样会要求批准（`updatePullRequestApproval`）。对于没有指定分支或未使用 `owner/name` 格式指定仓库的提交，`githubToolsApproval` 会拒绝。Discord 上的按钮需要 [Discord 设置](#discord-channel) 中的 Interactions Endpoint URL。
- **工具：** `coder` 拥有独立的沙盒和浏览器，参见 [浏览器与采集](#browser-and-captures)，其中具备克隆及运行仓库所需的工具，见 [克隆并运行项目](#clone-and-run-the-project)。它在其中使用 eve 的 `bash`、`read_file`、`edit_file` 和 `write_file`。沙盒中没有访问凭据，因此写入 GitHub 的操作必须通过应用中的工具，文件通过 [`commit_changes`](#clone-and-run-the-project) 进入 GitHub。拉取请求制品相关工具（`listPullRequestArtifacts`、`getPullRequestArtifact`、`publishPullRequestArtifact`）来自 `@github-tools/eve-extension`（不开放 `deletePullRequestArtifact`）。它保留 `web_search` 和 `web_fetch` 以阅读文档、议题以及请求链接的页面。面向公开聊天的根代理仍停用 `web_fetch`。

在 Slack 中，`coder` 会在收到请求的线程或私聊中工作。当请求者明确要求，或任务显然需要很多轮交互（例如涉及多个文件的功能）时，Nuxi 才会通过 `tools/open_code_channel.ts` 将请求移至 [代码频道](https://docs.slack.dev/ai/slack-code)，此功能与 `coder` 面向同一批人员。频道从已有线程开始，并邀请请求者。无需提及 Nuxi，频道中的消息会全部发送给它，整个频道共享一个会话，频道成员可通过 Slack 停止代理。为此，需要在 `slack/nuxi` 和 `slack/nuxi-preview` 连接器设置中启用 **Code Channels**，此操作会添加 `code_channels:manage` 作用域、`message.session` 和 `agent_session_stopped` 事件，以及 `groups:read` 和 `mpim:read` 机器人作用域。Discord 没有对应功能，继续使用线程。

身份验证使用安装在 `nuxi-code` 组织中的 `nuxt` GitHub App，通过连接到项目各环境的 Vercel Connect 连接器 `github/nuxi-code` 访问。`coder` 采用 `actAs: 'caller'`：每次调用均使用请求者的 GitHub 令牌，因此分支、提交和拉取请求都归请求者，GitHub 按其对 `nuxt/nuxt.com` 的访问权限执行。扩展的 `attribution` 仍会给 App 署名，拉取请求正文以 "Generated by nuxi-code" 收尾。请求者首次发起任务时，Nuxi 会提供登录按钮，让对方在 GitHub 账户上授权此 App；完成后继续任务。有 GitHub 用户身份时不会回退使用 App 自身的令牌。只有没有 GitHub 用户且启用 `NUXI_CLI_ADMIN=1` 的 `pnpm nuxi` 以 App 身份运行，因此本地测试使用 App 的权限。`searchCode` 已排除，因为自由文本查询可以指定另一仓库，而 `repositories` 的防护规则无法对其检查。App 需要 **Contents** 和 **Pull requests** 的读写权限，以及 **Metadata**、**Actions**、**Checks** 和 **Commit statuses** 的读取权限。

- **CI 检查：** `ci-ops` 预设添加八项只读 CI 工具（`getCiFailureContext`、`listWorkflows`、`listWorkflowRuns`、`getWorkflowRun`、`listWorkflowJobs`、`getWorkflowJobLogs`、`listCheckRuns`、`getCombinedStatus`），并排除可写的 CI 工具（`triggerWorkflow`、`cancelWorkflowRun`、`rerunWorkflowRun`、`createCommitStatus`）。Nuxi 会将 CI 问题（例如“`main` 上的 CI 失败了吗？”）直接交给 `coder`。由于 `NUXI_CLI_ADMIN=1` 会请 Connect 签发具备所有已挂载工具作用域的 App 令牌，本地运行 CLI 还需为 `nuxi-code` 添加 **Actions**、**Checks** 和 **Commit statuses** 的读取权限，并由 `nuxt` 组织所有者接受。

<a id="browser-and-captures"></a>

### 浏览器与采集

`coder` 拥有自己的沙盒（`coder/sandbox.ts`），内含 Chromium、[agent-browser](https://agent-browser.dev) 和 ffmpeg。它使用沙盒查看页面并制作任务所需的图像，无需交给人手动操作。例如，展示项的拉取请求会附上截图和标志。如果任务仅需要采集内容，例如制作一段用于回复 Slack 的页面视频，则不会开启拉取请求。

- **浏览器：** `coder/extensions/browser/` 将 [`@agent-browser/eve`](https://www.npmjs.com/package/@agent-browser/eve) 挂载为 `browser__*`，可打开并操作任何公开页面。它还可以打开沙盒自身的 `http://localhost:<port>`，供 `coder` 采集从克隆仓库运行的应用。沙盒不存放凭据。在 Vercel 上，沙盒防火墙（`coder/sandbox.ts` 中的 `networkPolicy`）会拒绝连接到所有私有地址。本地 Docker 沙盒没有此网络规则，只在采集工具中拒绝使用沙盒自身回环地址以外的私有地址。采集工具操作的是同一个浏览器，即使模型提出多个调用，也会依次运行。
- **`capture_screenshot`：** 保存 2560×1440 的 WebP（与 `public/assets/websites/` 格式一致），并向模型展示该帧。其 `cookies`、`hideElements`、`removeElements`、`scripts` 和 `delay` 选项与 `content/showcase.yml` 中的 `screenshotOptions` 相同。
- **`record_video`：** 播放一组步骤并显示光标，保存无声的 MP4，并向模型展示视频中均匀分布的六帧。GitHub 只能内嵌播放上传到其附件中的视频，`publish_media` 会上传到该位置。
- **`publish_media`：** 将采集结果作为仓库附件上传到 GitHub（与 [`gh --attach`](https://docs.github.com/en/github-cli/github-cli/attaching-files-with-github-cli) 相同的上传方式），并在 GitHub 提供下载时返回链接和 Markdown。这样就能将采集结果放进拉取请求正文，无需写入仓库。图片以 `![alt](url)` 内嵌，独占一行的视频 URL 将渲染为播放器。只有当公开仓库的拉取请求、议题或评论内嵌附件时，GitHub 才会将该链接对所有人开放，因此未被内嵌的采集链接（如仅用于回复 Slack）可能返回 404。GitHub 没有提供删除附件的方法。

这些工具均会调用 `assertCanUseGithubTools`，因此与 GitHub 工具面向同一批人员。`coder/skills/` 中的两项技能定义了操作流程：`showcase-entry` 用于添加完整的展示项，`visual-evidence` 用于为拉取请求采集素材。

设置：

- **部署：** 每次构建时，`eve build` 会向沙盒快照安装一次浏览器，约耗时一分钟。会话从该快照启动。
- **对话中的文件：** eve 会将 Slack 消息的附件保存到根会话沙盒的 `/workspace/.eve/attachments/` 下。`coder` 使用独立的沙盒，且只会收到任务的文本，因此文件要分两步传递。根代理先通过 `agent/tools/` 中的 `share_attachments` 工具用附件路径将文件复制到以会话 ID 为键的存储（该工具开放给与 `coder` 相同的人）。之后，`coder` 调用 `receive_attachments`，用父会话的 ID 从存储中读取文件并写入 `/workspace/shared/`，保留 eve 分配的目录名称，以供 `bash` 和 `read_file` 读取。模型不会自行指定会话，因此 `coder` 只会获取触发它的对话中的文件。每次调用最多传 5 个文件，每个最多 10 MB，保留 1 小时。存储（`agent/lib/handoff.ts`）使用 `REDIS_URL` 指定的 Redis，与 Discord 频道共享 Redis，在 `nuxi:handoff:*` 下存放。没有 `REDIS_URL` 时会使用本地临时目录，只能在一台机器上工作：Vercel 上工具会失败并提示此变量，因此所有需要在会话间传文件的环境（包括预览环境）都应设置 `REDIS_URL`。
- **本地：** 在运行 `pnpm nuxi` 前需要启动 Docker，首次调用浏览器时会构建沙盒镜像，约耗时两分钟。没有 Docker 时 eve 回退到 just-bash，它无法运行原生二进制文件，因此浏览器和采集工具无法使用。在搭载 Apple 芯片的 Mac 上，Docker 沙盒不提供浏览器，因为 Chrome for Testing 没有 Linux arm64 构建。
- **附件令牌：** `publish_media` 需要在 eve 服务上设置 `NUXI_GITHUB_ATTACHMENTS_PAT`，即 GitHub 个人访问令牌。GitHub 仅接受使用个人访问令牌上传附件：使用 `nuxi-code` 的安装令牌或通过 App 登录人员的令牌都会返回 404（[cli/cli#14309](https://github.com/cli/cli/issues/14309)）。因此此工具不会使用请求者的令牌，所有附件都归该令牌所属的账户。该账户需要有权写入 `coder` 发布素材的各个仓库，经典访问令牌需要具备 `repo` 作用域。由于 GitHub 不会针对这个令牌检查 App 的安装状态，因此工具会先确认仓库上是否安装了 `nuxi-code` App。请使用机器人的令牌。未设置此环境变量时，工具会报告缺少令牌，其他工具仍然可用。
- **本地访问 GitHub：** GitHub 工具和 `commit_changes` 需要链接到 Vercel 项目（`vercel link`），因为 Vercel Connect 使用项目的 OIDC 令牌进行身份验证。没有链接的项目时，会报 `VercelOidcTokenError`。
- **本地发布：** 在 `.env` 中设置 `NUXI_GITHUB_ATTACHMENTS_PAT`。安装检查也和 GitHub 工具一样需要一个已链接的 Vercel 项目。
- **`--no-default-extensions`：** `dev` 脚本会传入此标志，停用 eve 随附的自我修改子代理。该子代理使用 just-bash 沙盒，而 `coder` 首次打开自己的沙盒时，eve 会准备所有沙盒。在准备该沙盒时会在 `layers/nuxi` 中运行 `pnpm add just-bash`，由于其中的构建脚本被忽略，命令执行会失败，并留下一个多余的锁文件。

<a id="clone-and-run-the-project"></a>

### 克隆及运行项目

`coder` 在沙盒内操作仓库的克隆，因此可以搜索代码、运行项目检查、启动开发服务器以及采集已更改的页面。这套流程不依赖特定项目：沙盒提供工具，`run-project` 技能会让 `coder` 阅读各项目的安装和运行方式。

- **克隆：** `coder` 会通过 `bash` 自行运行 `git clone`，将仓库克隆到 `/workspace/repos/<owner>/<name>`。沙盒不存放 GitHub 凭据，因此可以克隆公开仓库，无法克隆私有仓库，也无法执行 `git push`。能够克隆任何公开仓库，因此 `coder` 可运行议题链接中的模板或复现项目。提交仍仅限于安装了 App 的仓库。
- **`code` 扩展：** `coder/extensions/code.ts` 挂载 eve 的 [`code`](https://eve.dev/docs/code-extension)，添加 eve 的 `bash`、`read_file`、`edit_file` 和 `write_file` 指引以及 `code__investigate` 和 `code__review` 技能，并让 `coder` 读取距离正在处理的文件最近的 `AGENTS.md` 或 `CLAUDE.md`。
- **`commit_changes`：** 文件进入 GitHub 的唯一方式。它会将 `coder` 通过 `git add` 暂存的文件合并为一个提交，包括新增、修改和删除的文本或二进制文件，因此图片可以像其他文件一样提交。它从沙盒读出已暂存的文件（`agent/lib/clone.ts`），并用与 GitHub 工具相同的令牌在应用中提交（`agent/lib/github-files.ts`），因此作者是提出请求的人。一次提交最多包含 200 个文件，共 10 MB，且只接受普通文件：可执行文件和符号链接会被拒绝，因为 GitHub 会将它们写为普通文件。
- **分支：** 使用 `nuxi/*` 分支或开启的拉取请求的 head 分支。默认分支不接受提交。新分支从克隆当前所在的提交开始。已有分支也必须指向此提交，因为提交会发送完整文件，若指向其他提交就会覆盖其中的改动。随后克隆会移动到目标分支的新提交，下一次调用只会提交之后暂存的内容。
- **合并提交：** 处理拉取请求冲突时，`coder` 会在克隆中将基线分支合并到拉取请求的分支，解决冲突并暂存变更。`commit_changes` 创建包含两个父提交的合并提交。它只发送 `coder` 解决冲突或更改的文件，其余文件已在 GitHub 上。
- **签名：** 仅有一个父提交时，通过 GitHub 的 `createCommitOnBranch` 创建提交并签名。该 mutation 无法创建合并提交，所以合并提交由 REST Git API 创建，无法签名。要求提交必须签名的分支规则会拒绝它。
- **为什么不在沙盒中提交：** eve 的 Git 扩展提供了 `gh-signed-commit` 脚本。它在沙盒内运行，使用由沙盒防火墙替换为令牌的占位符。脚本运行时，沙盒中的其他进程可能读取占位符，并以请求者的身份调用 GitHub。沙盒会运行未经团队审查的代码（例如安装脚本或议题中的复现项目），因此令牌始终只由应用持有。
- **运行：** 沙盒模板（`coder/sandbox.ts`）在已经带有 Node.js 和 npm 的 eve 镜像中添加 `build-essential`、Corepack 和 Bun。Corepack 的 `pnpm` 和 `yarn` 使用项目在 `packageManager` 中指定的版本。`coder` 使用 `bash` 启动开发服务器，此命令在等待结束后仍会在后台运行，然后代理打开 `http://localhost:<port>`。沙盒配有 4 个 vCPU 和 8 GB 内存。
- **无法运行的内容：** 需要密钥或服务才能启动的项目。沙盒中不含这些资源，同时 `coder` 会说明无法运行的页面或检查。
- **生命周期：** `coder` 回复后五分钟，eve 会停止空闲沙盒，并结束其中的进程。文件会保留，因此在后续请求中可以找到克隆和 `node_modules` 并重新启动服务器。

<a id="open-nuxi-to-more-repositories"></a>

### 让 Nuxi 支持更多仓库

`coder` 并非为 `nuxt/nuxt.com` 定制。它的工具接收仓库作为输入，沙盒按项目要求运行，项目知识来自该项目自身的 `AGENTS.md` 和 README。由 `nuxi-code` App 的安装位置决定它可以写入哪些仓库。

- **访问权限归属：** 每次写入都使用请求者经 `nuxi-code` App 签发的 GitHub 令牌（`actAs: 'caller'`）。GitHub 只在已安装该 App、且该用户具有访问权限的仓库中接受此令牌，并应用用户在该仓库中的角色。因此，安装 App 不会赋予超过 GitHub 已授予的权限，维护者可以执行维护操作，读者只能读取。
- **附件：** `publish_media` 使用 `NUXI_GITHUB_ATTACHMENTS_PAT` 上传，而 GitHub 不会将此令牌限制在 App 的作用域中。因此该工具先请求 Vercel Connect 提供该仓库的 App 令牌，Connect 无法提供时会拒绝上传。
- **默认分支不接受写入：** 无论哪个仓库，`commit_changes` 都会写到 `nuxi/*` 分支或开启的拉取请求所对应的分支。只有经人工合并拉取请求，改动才会进入默认分支。

要在某个仓库上启用 Nuxi：

1. 在其中安装 `nuxi-code` App。在整个账户级别安装 App 时，会覆盖该账户的全部仓库。
2. 赋予 `NUXI_GITHUB_ATTACHMENTS_PAT` 所属账户对该仓库的写入权限。
3. 在仓库自己的 `AGENTS.md` 或 README 中说明如何安装和运行。仅在需要记录无法放入这些文件的内容时，才在 `coder/instructions.md` 中添加一节，例如关于 `nuxt/nuxt.com` 的说明。

若要让 Nuxt 团队外的人在各自的仓库使用 Nuxi，还需要实现以下功能：

- **私有仓库：** `coder` 不带凭据执行克隆。克隆私有仓库需要令牌。eve 的 `executeGitHubShell`（`eve/extensions/git/sandbox`）会通过沙盒防火墙向单条命令临时提供令牌。命令运行时，沙盒中的代码可以使用临时提供的令牌，因此应提供仅读取该仓库的 App 令牌，避免使用个人令牌。
- **附件：** `NUXI_GITHUB_ATTACHMENTS_PAT` 所属账户无法访问别人的仓库，因此无法用这种方式在那些仓库发布采集结果。
- **请求者：** `canUseGithubTools` 仅在 Slack 和管理员 Discord 频道向 Nuxt 团队成员开放 `coder`。要向其他用户开放，需要为他们制定访问规则和沙盒时长限制。

## Caller identity

`agent/lib/identity/context.ts` 为每个连接入口解析 `Context.person`（ID、名称、是否为机器人），并由 `agent/lib/identity/caller-instructions.ts` 将其渲染至始终启用的提示词，以便回答“我是谁？”。Discord 的显示名称（`global_name`）来自收到的消息载荷；提及时使用的 `@` 账号名（`username`）仍保留在鉴权上下文中供后续使用，模型看到的是显示名称。Slack 的 `app_mention`/`message` 事件只携带用户 ID：下面介绍的 Slack 访问检查会通过 `users.info` 查找发送者，并传入其显示名称。

## Slack 访问权限和对话线程

每个 Slack 调用者都会进入管理员模式，因此 `agent/channels/slack.ts` 只接纳 **所属工作区的正式成员**：`agent/lib/slack/members.ts` 会拒绝访客（`is_restricted`、`is_ultra_restricted`）、已停用的账户，以及在 eve 服务上设置了 `SLACK_TEAM_ID` 时来自其他工作区的 Slack Connect 用户。一次 `users.info` 调用（缓存 10 分钟）同时返回访问判定所需的信息与调用者姓名。如果查询失败，消息会被丢弃。`onAnswers` 对批准和问题选项的点击采用同样的检查，因此访客无法批准成员线程中的 `coder` 变更。来自同一工作区的其他应用机器人仍可访问 Nuxi，但无法进入管理员模式。

Nuxi 也会 **跟进它参与的线程**：即使其中的回复没有提及 Nuxi，也会带着 `status: 'deferred'` 和一行指引发给它。如果回复是写给别人的，Nuxi 会调用 `no_reply`（`agent/tools/no_reply.ts`）。在顶层消息中仍需提及 Nuxi。

任务需要做出明确选择时（例如“只报告，还是也开启拉取请求”），Nuxi 会用 **`ask_question`**（`agent/tools/ask_question.ts`）提问：Slack 将选项呈现为单选按钮，点击后由 `onAnswers` 处理。eve 的 Slack 卡片不会在选项旁提供 **输入你的答案** 按钮（该按钮仅在开放式问题中出现），因此被询问者可以在线程中回复其他答案：回复会作为新消息发给 Nuxi，并撤回问题。其他人的回复会等到问题解决，但任一正式成员均可点击选项。在 CLI 中，选择题也接受输入答案。此工具仅在 Slack 和本地 CLI 中提供，因为网页聊天和 Discord 尚未提供提问界面。`evals/questions/` 检查 Nuxi 何时使用它。

计划任务、`coder` 的提交和拉取请求编辑均使用批准卡片。卡片将请求显示为清晰的问题，逐行列出字段，例如 **何时**“每周一 09:30（Europe/London）”，无需显示工具的原始输入（`agent/lib/slack/approval-cards.ts` 是保留 eve 按钮的渲染器）。`messageContext: { users: true }` 会在模型读取的内容中填入消息发送者的姓名（包括线程回复），从而让 Nuxi 知道每句话由谁发送。

每条最终回复发出时，会把指向 nuxt.com 的根相对链接转为绝对链接（Slack 无法打开 `/docs/…`），还会带有一行 **来源**，以绝对链接列出它链接或读取的 nuxt.com 页面，以及 **Helpful（有帮助）** / **Not helpful（无帮助）** 按钮（`agent/lib/slack/reply.ts`）。正式成员的点击经 `onInteraction` 到达 `server/api/internal/reply-feedback.post.ts`，发送包含评价、频道和消息的 `Nuxi Reply Rated` PostHog 事件。如果回复太长而无法使用 Slack 块，则会以普通 Markdown 或片段发送，不带这些附加元素。

如果回答依据数据，Nuxi 在写出回复前调用 **`show_chart`** 或 **`show_table`**（`agent/tools/`），将 Slack 的原生 [图表](https://docs.slack.dev/reference/block-kit/blocks/data-visualization-block) 或可排序的 [表格](https://docs.slack.dev/reference/block-kit/blocks/data-table-block) 放在回复正文下方，最多包括 2 张图表和 1 个表格（`agent/lib/slack/visuals.ts`）。输入遵循 Slack 的限制，因此 Slack 无法接收的图表会导致工具报错，模型可据此修正。某轮如果调用了工具但在调用前就写出了答案，`turn.settled` 会补发该文本和可视化，避免丢失内容。与 `ask_question` 一样，这两个工具仅在 Slack 和本地 CLI 中提供。`evals/visuals/` 检查 Nuxi 使用它们的时机。

连接器设置（`slack/nuxi` 和 `slack/nuxi-preview`，进入 **Advanced**）：

- **触发事件类型：** `message.channels` 和 `message.groups`，用于跟进线程。
- **机器人权限作用域：** `users:read`（访问检查必需，否则无法通过审核）、`channels:history` 和 `groups:history`（用于跟进线程）、`search:read.public`（供 `search_slack` 使用）、`channels:read`、`groups:read`、`im:read` 和 `mpim:read`（计划任务每次运行前都会用 `conversations.info` 检查目标对话，需要与对应类型匹配的读取权限）。

`agent/tools/search_slack.ts` 使用 Slack 的 [实时搜索 API](https://docs.slack.dev/apis/web-api/real-time-search-api) 搜索公开频道。它只在 Slack 管理员模式下提供，并使用每条消息独有的 `action_token`，因此只适用于由提及或私聊发起的交互轮次。

## 计划任务

`agent/schedules/tasks.ts` 使用 eve 的实验性 [动态计划](https://eve.dev/docs/experimental/dynamic-schedules)：用户在 Slack 中请 Nuxi 执行周期性或一次性任务（例如“每周一巴黎时间上午 9 点，在这里发布正在考虑的展示项”），Nuxi 会调用延迟执行的 `schedule__tasks__*` 工具。目标频道、线程和创建者均来自 Slack 会话，不由模型指定。每个人只能通过 Slack 管理自己创建的计划，创建或修改时会要求批准。每次运行前，Nuxi 会确认创建者仍是正式成员且仍在频道内，否则停用该计划。运行 `eve dev` 时计划不会自动触发，可请 Nuxi 立即运行一次（`invoke`）。固定工作流则定义在下面的代码中。

## 评估

`evals/` 用真实模型检查 `agent/instructions.md` 中的回复规则，用固定结果替代 `search_docs` 等工具（`allowToolStubs` 仅在 `agent/channels/eve.ts` 中向本地 `eve dev` 调用者授予）：

```sh
pnpm eval:nuxi                 # every eval
pnpm eval:nuxi threads         # one directory
pnpm eval:nuxi --repeat 3      # results vary; repeat before trusting a prompt change
```

它们只需要 AI Gateway 访问权限。修改指引中的回复行为时，请添加或更新测试用例。

## Data retention

`agent/schedules/data-retention.ts` calls `POST /api/internal/data-retention` daily at 3:30 UTC. The route runs `purgeExpiredNuxiData` (`server/utils/data-retention.ts`), which deletes:

- chats not updated for 12 months (their messages and votes cascade)
- `agent_daily_usage` counters older than 7 days

It then runs the main app's `purgeExpiredSiteData`, which deletes accounts not seen for 12 months and page feedback older than 12 months.

Each run deletes at most 5,000 rows per table, so a backlog drains over several runs. Test locally with `curl -X POST "http://localhost:3000/eve/v1/dev/schedules/data-retention"`.

## Scheduled Slack workflows

Shared helpers live in `agent/lib/workflow/shared.ts` (`sendToSlack`, auth, config). Each workflow keeps its own prompt, cron, and runner in `agent/schedules/<id>.ts`, with the procedure in `agent/skills/<id>/SKILL.md`.

### Adding a workflow

1. **Skill** — `agent/skills/<id>/SKILL.md` with `description` frontmatter and the full procedure (tool calls, output format, Slack delivery rules).
2. **Schedule** — `agent/schedules/<id>.ts`:
   - `defineSchedule({ cron, run })` calling `sendToSlack` (or export a `run<Id>` helper reused by ops).
   - Workflow-specific constants (`SKILL_ID`, default window, custom message) stay in this file.
3. **Preview trigger** (optional) — add `POST('/eve/v1/ops/<id>/trigger', …)` in `agent/channels/ops.ts` (full path required for Vercel routing), wired to the schedule's `run<Id>` export.
4. **Test locally** — Eve dev dispatch (no auth): `POST /eve/v1/dev/schedules/<id>`.

Example schedule skeleton:

```ts
import { defineSchedule } from 'eve/schedules'
import { sendToSlack, resolveSinceDays, skillWorkflowMessage } from '../lib/workflow/shared.js'

const SKILL_ID = 'my-workflow'

export async function runMyWorkflow({ to, appAuth, sinceDays }) {
  // No second argument: falls back to `workflow.sinceDays` in Global Config (then 7)
  const days = await resolveSinceDays(sinceDays)
  return sendToSlack({
    to,
    appAuth,
    message: skillWorkflowMessage(SKILL_ID, days)
  })
}

export default defineSchedule({
  cron: '0 9 * * 1',
  async run({ to, waitUntil, appAuth }) {
    waitUntil(runMyWorkflow({ to, appAuth }))
  }
})
```

All schedules use UTC and do not shift with daylight saving time. Reports are spread across the week; the standalone SEO report runs twice per calendar month.

| Workflow | Schedule (UTC) |
| --- | --- |
| Firehose summary | Weekdays at 08:00 |
| Weekly digest | Monday at 09:00 |
| Showcase check | Tuesday at 09:00 |
| Showcase discovery | Thursday at 09:00 |
| SEO opportunities | 1st and 15th of each month at 10:00 |

### Weekly digest

Single Monday digest: traffic (trend, top sections, referrers/audience), Search Console changes and SEO recommendations, docs feedback, Nuxi quality/runs, Nuxi-scoped AI Gateway spend, and **Fix this week** prioritized by traffic, feedback and evidenced opportunities.

- Schedule: `agent/schedules/weekly-digest.ts` — Monday 09:00 UTC
- Skill: `agent/skills/weekly-digest/SKILL.md`
- Preview trigger: `POST /eve/v1/ops/weekly-digest/trigger`
- Browser traffic via `vercel-mcp__count_pageviews` + `vercel-mcp__aggregate_pageviews`.
- MCP and agent-facing traffic via the read-only `vercel-mcp__create_observability_query` tool using `vercel.request.count`: Nuxt and Nuxt UI each report `/mcp`, explicit `.md` URLs, `Accept: text/markdown`, and discovery endpoints such as `/llms.txt`. The reusable ad-hoc recipe is in `agent/skills/ecosystem-usage/SKILL.md`.
- Spend via `ai_gateway__report` (scoped to `app:nuxi` tags and/or `AI_GATEWAY_REPORT_API_KEY_NAME` — never account-wide); runs via `vercel-mcp__list_agent_runs`.
- Search via the admin MCP's Search Console tools, using the digest's N-day window ending 3 days ago and the preceding equal-length window. `seo-opportunities` owns the reusable analysis procedure; compact mode validates at most 2 pages.

### Firehose summary

Summarizes `#firehose-nuxt` (Octolens social mentions) and posts highlights to the workflow channel.

- Schedule: `agent/schedules/firehose-summary.ts` — weekdays 08:00 UTC (last 24h)
- Skill: `agent/skills/firehose-summary/SKILL.md`
- Tool: `read_slack_channel_history` (`agent/tools/slack-channel-history.ts`)
- Preview trigger: `POST /eve/v1/ops/firehose-summary/trigger?sinceHours=24`

The Nuxi Slack bot must be invited to `#firehose-nuxt`. Required Connect scopes: `channels:read`, `channels:history` (plus `groups:read`, `groups:history` for private channels).

### Showcase check

Fetches the homepage of every site on `/showcase` and flags the ones that no longer serve Nuxt, so they can be removed or updated in `content/showcase.yml`.

- Schedule: `agent/schedules/showcase-check.ts` — Tuesday 09:00 UTC
- Skill: `agent/skills/showcase-check/SKILL.md`
- Tool: `check_showcase_sites` (`agent/tools/check_showcase_sites.ts`, admin only) — also answers ad-hoc questions such as "is Upwork still on Nuxt?"
- Preview trigger: `POST /eve/v1/ops/showcase-check/trigger`

The site list comes from `POST /api/internal/content` (`kind: "showcase"`), so the check always matches what is live. Detection lives in `agent/lib/showcase/check.ts`: any Nuxt marker (`__NUXT_DATA__`, `window.__NUXT__`, `#__nuxt`, `/_nuxt/`, `data-n-head`) confirms a site. A site is only reported as switched when it served a real page without one. Sites behind bot protection (Cloudflare, Akamai, Vercel challenge) often reject requests from Vercel's datacenter IPs, and which ones do changes from run to run; they are listed as "couldn't check", never as switched.

### Showcase discovery

Finds candidates to consider adding, separately from checking existing entries.

- Schedule: `agent/schedules/showcase-discovery.ts` — Thursday 09:00 UTC
- Skill: `agent/skills/showcase-discovery/SKILL.md` (also available on request)
- Tool: `discover_showcase_candidates` — admin only, with per-call authorization; `sinceDays` defaults to 7 and `limit` to 20 (maximum 30).
- Preview trigger: `POST /eve/v1/ops/showcase-discovery/trigger?sinceDays=7`

Reads the public `https://nuxt.fyi/api/hits?page=N&sort=scanned_at&order=desc` feed (at most 3 pages), filters by scan date and source safety label, excludes current showcase hosts (including `www` and final redirect hosts), and deduplicates results. Lower Tranco rank sorts first, then most recent scan; unranked sites remain eligible. The result includes titles, detection signals and nuxt.fyi evidence links. The skill shortlists at most 5 with a reason to review each; it does not add content or contact site owners.

These are recent scans, including rescans, not necessarily newly launched sites. The API is public but not a versioned contract; schema/HTTP failures surface explicitly. Pagination or sort mismatches stop discovery with a coverage warning. Reports disclose the bounded sample and any omitted candidates. `api/recent` was tested but ignored requested filters on the live service, so this workflow uses the Nuxt-only hits feed. No API key or arbitrary candidate-site fetching is required.

### SEO opportunities

- Schedule: `agent/schedules/seo-opportunities.ts` — 1st and 15th of each month at 10:00 UTC
- Skill: `agent/skills/seo-opportunities/SKILL.md` (also available on request)
- Preview trigger: `POST /eve/v1/ops/seo-opportunities/trigger?sinceDays=28` (1–90 days)

使用现有的管理员 MCP 工具 `search-console-analytics`、`search-console-inspect-url`、`search-console-sitemaps`、`page-head` 和 `crux-web-vitals`。独立报告默认使用 28 天，独立于 `workflow.sinceDays`，比较截至 3 天前、长度明确且相等的时间窗口。每月两次的报告采用有意重叠的滚动 28 天窗口，以保留足够的数据用于判断趋势。默认情况下，每次分析查询都涵盖 nuxt.com 及其所有子域（HTTP 和 HTTPS），包括 ui.nuxt.com。记分卡涵盖整个域名范围。按站点划分的 **By site** 部分单独查询所选主机的汇总数据，每项页面发现都标注其实际主机名。未分组的总量和每日趋势用于呈现整体情况，页面比较用于识别增长和下降。给出建议前，最多选取 5 个页面，分别对其成对比较查询，并检查当前内容、反馈、索引状态和实际使用中的性能。

Slack 报告包含 **Scorecard**、**What improved**、**What regressed**、**Do next** 和 **Watch next**。报告会确定至多 3 项优先更改，例如一段拟好的摘要、拟增补的具体章节或示例，或者已验证的内部链接，每项都说明依据、工作量和成效检查方式。每项下降和行动都显示其占总点击量变化的比例，行动也按该比例排序。发生重定向的 URL 会被视为迁移，报告会合并新旧 URL 的数据。监测项包含页面或查询、基准、复查时间和建议的调查触发条件。报告会明确指出未读取的页面和无法进行的对比。简洁的每周摘要模式保留一项增长、一项下降和最优先的行动。两个工作流都只生成报告。缺少凭证或 API 失败会在报告中体现，每周摘要的其他部分仍会生成。

Both standalone and compact reports check daily date coverage before calculating changes. Search Console retains only 16 months, and reporting can lag beyond 3 days. Incomplete or unverified windows show separately labelled available totals and a coverage limitation instead of misleading period deltas. On request, the skill can narrow the report to an exact host using a replacement filter and suitable content readers. The admin SEO MCP prompt exposes the same selection through `host` (default `*.nuxt.com`, which includes the apex too). URL-prefix Search Console properties may not cover subdomains; the report must disclose that limitation. Content readers, docs feedback and origin performance evidence must match the actual site; nuxt.com evidence cannot be attributed to another host.

Google 凭据配置在负责提供 `/mcp/admin` 的 **Nuxt Web 运行时**：`NUXT_GOOGLE_SEARCH_CONSOLE_CLIENT_EMAIL`、`NUXT_GOOGLE_SEARCH_CONSOLE_PRIVATE_KEY`、可选的 `NUXT_GOOGLE_SEARCH_CONSOLE_SITE_URL`（默认为 `sc-domain:nuxt.com`），以及 `NUXT_GOOGLE_CRUX_API_KEY`。服务账号需要获得对应 Search Console 资源的读取权限。Eve 使用 `NUXT_MCP_ADMIN_TOKEN` 服务令牌调用 `/mcp/admin`，不会将 Google 凭据传给模型。

### Discord mirror

Set `discord.digestChannel` (raw Discord channel id) in Global Config to also post workflow reports to a Discord channel — distinct from `discord.channels`, which only gates live @mentions. This reuses the Slack-generated text (no second agent run): `agent/lib/discord/digest-mirror.ts` reads the finished Slack session's final message, `agent/lib/discord/format.ts` converts Slack-only syntax (`<url|label>` links, `:nuxter:`-style emoji, bare `@names`) to Discord Markdown, then posts via the unwrapped Discord adapter (so conversion runs once). Conversion is best-effort — an emoji shortcode outside the known set passes through unchanged. Unset disables the mirror; a mirroring failure is logged and never affects the Slack post. The bot needs **View Channel** + **Send Messages** in the target channel.

### Test locally

With the dev server running (`pnpm dev` from repo root — Eve is bundled via the Nuxt module):

```sh
curl -X POST "http://localhost:3000/eve/v1/dev/schedules/weekly-digest"
curl -X POST "http://localhost:3000/eve/v1/dev/schedules/firehose-summary"
curl -X POST "http://localhost:3000/eve/v1/dev/schedules/showcase-check"
curl -X POST "http://localhost:3000/eve/v1/dev/schedules/showcase-discovery"
curl -X POST "http://localhost:3000/eve/v1/dev/schedules/seo-opportunities"
# -> { "scheduleId": "...", "sessionIds": ["..."] }
```

### Test on preview

```sh
curl -X POST "https://<preview-url>/eve/v1/ops/weekly-digest/trigger?sinceDays=7" \
  -H "Authorization: Bearer $INTERNAL_API_SECRET"

curl -X POST "https://<preview-url>/eve/v1/ops/firehose-summary/trigger?sinceHours=24" \
  -H "Authorization: Bearer $INTERNAL_API_SECRET"

curl -X POST "https://<preview-url>/eve/v1/ops/showcase-check/trigger" \
  -H "Authorization: Bearer $INTERNAL_API_SECRET"

curl -X POST "https://<preview-url>/eve/v1/ops/showcase-discovery/trigger?sinceDays=7" \
  -H "Authorization: Bearer $INTERNAL_API_SECRET"

curl -X POST "https://<preview-url>/eve/v1/ops/seo-opportunities/trigger?sinceDays=28" \
  -H "Authorization: Bearer $INTERNAL_API_SECRET"
```

**eve** 运行时需要 `INTERNAL_API_SECRET` 和用于连接管理 MCP 的 `NUXT_MCP_ADMIN_TOKEN`（触发端点也接受该令牌）。本地开发和 Vercel 预览会自动使用 Connect 客户端 `slack/nuxi-preview`；生产环境使用 `slack/nuxi`（可用 `SLACK_CONNECTOR` 覆盖）。管理 MCP 连接凭借 `NUXT_MCP_ADMIN_TOKEN` 服务令牌调用同一部署上的 `/mcp/admin`。对于 `weekly-digest`，还需要 `NUXI_VERCEL_TEAM_ID`、`NUXI_VERCEL_PROJECT_ID`（nuxt.com）、`NUXI_VERCEL_NUXT_UI_PROJECT_ID`（Nuxt UI），以及用于费用和令牌统计的 `AI_GATEWAY_API_KEY`（可选 `AI_GATEWAY_REPORT_API_KEY_NAME` / `AI_GATEWAY_REPORT_TAGS`）——两个连接均要求管理员权限，因此只可通过计划任务、Slack 或管理入口访问。

### Global Config

One root key per surface — each self-contained, so you never have to jump elsewhere to see all of a surface's config:

```json
{
  "admin": {
    "githubLogins": ["some-github-login"]
  },
  "slack": {
    "workspace": "vercel",
    "channels": {
      "digest": { "id": "C0123ABC", "name": "project-nuxi" },
      "firehose": { "id": "C0456DEF", "name": "firehose-nuxt" }
    }
  },
  "discord": {
    "channels": {
      "admin": ["1234567890123456"],
      "public": ["6543210987654321"],
      "autoRespond": ["1111111111111111"]
    },
    "digestChannel": "1234567890123456"
  },
  "workflow": {
    "sinceDays": 7,
    "manualTrigger": false
  }
}
```

- `admin.githubLogins` — extra admin GitHub logins on top of the core team (`server/utils/team.ts`, main Nuxt app). Locally (and on preview), `NUXT_ADMIN_GITHUB_LOGINS` is a comma-separated overlay of the same list so you can test web-chat admin without Global Config; ignored when `VERCEL_ENV=production`. Re-sign-in after changing it.
- `slack` — workspace subdomain + the two known channel refs, consumed by `agent/lib/slack/config.ts` / `slack/api.ts`.
- `discord` — the live-dispatch allowlist (`channels.admin` / `channels.public` / `channels.autoRespond`) and the optional digest-mirror target (`digestChannel`), consumed by `agent/lib/discord/access.ts`. `admin` grants admin mode; `public` and `autoRespond` stay on the public toolset (`autoRespond` answers without an `@mention`).
- `workflow` — the only cross-cutting knobs left: digest window and the manual-trigger safety switch, consumed by `agent/lib/workflow/config.ts` / `workflow/shared.ts`.

Every field is optional and falls back to a sane default: `sinceDays` → 7, `slack.workspace` → `vercel`, each Slack channel's `id` → `name` → a hardcoded default (`project-nuxi`/`firehose-nuxt`, resolved via `users.conversations` — slower, and needs `channels:read`/`groups:read`), `manualTrigger` → `false` (production `/ops/*/trigger` stays disabled; preview is always allowed), `discord.digestChannel` → mirror disabled, `discord.channels` unset/empty → deny everywhere. Preview and production share the same `GLOBAL_CONFIG` store.

`admin`, `slack`, `discord`, and `workflow` are all read through `agent/lib/global-config.ts` (`readGlobalConfig`), a thin wrapper around `@vercel/global-config` that caches each key set for 30s (a single scheduled run can otherwise trigger several redundant reads of the same key) and turns a Global Config outage into a logged warning + empty result instead of an unhandled throw. Each is parsed with zod, so a malformed dashboard edit falls back to defaults with a clear warning instead of failing silently.
