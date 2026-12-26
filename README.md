<a href="https://nuxt.com"><img width="1200" alt="Nuxt Website" src="./public/website.jpg"></a>

[![Install in Cursor](https://nuxt.com/mcp/badge.svg)](https://nuxt.com/mcp/deeplink)
[![Install in VSCode](https://nuxt.com/mcp/badge.svg?ide=vscode)](https://nuxt.com/mcp/deeplink?ide=vscode)

# nuxt.com

Welcome to the Nuxt website repository available on [nuxt.com](https://nuxt.com).

[![Nuxt UI](https://img.shields.io/badge/Made%20with-Nuxt%20UI-00DC82?logo=nuxt.js&labelColor=020420)](https://ui.nuxt.com)
[![nuxt.care](https://img.shields.io/badge/Health%20by-nuxt.care-84cc16?labelColor=020420)](https://nuxt.care)

## Quickstart

No environment variables are required — the site runs out of the box:

```bash
corepack enable
pnpm install
pnpm dev
```

In this default mode (`--ui-only`):

- The docs are cloned from the public [nuxt/nuxt](https://github.com/nuxt/nuxt) and [nuxt/examples](https://github.com/nuxt/examples) repositories.
- Ecosystem APIs (`/api/v1/**` — modules, templates, etc.) are proxied to nuxt.com.
- The Nuxi agent is visible but disabled: the Eve runtime is not spawned, so no AI keys are needed.

## Development modes

| Command | What it does |
|---------|--------------|
| `pnpm dev` | UI-only mode — zero config, no Eve agent, ecosystem APIs proxied to nuxt.com |
| `pnpm dev:nuxi` | UI-only mode + the Nuxi agent — spawns the Eve runtime (needs `AI_GATEWAY_API_KEY` and `INTERNAL_API_SECRET`) |
| `pnpm nuxi` | Eve TUI only — `layers/nuxi`'s `dev` script (`eve dev`) |
| `pnpm dev:full` | Full mode — spawns the Eve agent runtime and fetches the Nuxt ecosystem locally |

`pnpm dev:full` requires some environment variables (see [`.env.example`](./.env.example), notably `AI_GATEWAY_API_KEY` for the agent). All variables in `.env.example` are optional and grouped by feature — only set what you need.

### Working on the docs

The docs live in the [nuxt/nuxt](https://github.com/nuxt/nuxt) repository. To edit them locally, clone/fork the repo somewhere outside this project and point the `NUXT_V2_PATH` / `NUXT_V3_PATH` / `NUXT_V4_PATH` / `NUXT_V5_PATH` variables in your `.env` to your local checkout (use `pwd` — or `echo %cd%` on Windows — inside the clone to get the path). Same goes for `NUXT_EXAMPLES_PATH` with [nuxt/examples](https://github.com/nuxt/examples).

### Previewing a pull request

`/pull/:repo/:number` mirrors `github.com/nuxt/:repo/pull/:number`: it renders the site's content pages with that pull request's content (any other page redirects to production), and lands on the first page it changes. `:repo` is `nuxt`, `cli`, `examples` or `nuxt.com`, and the pull request's base branch picks which content it replaces (`nuxt/nuxt`'s `main` is the 5.x docs). Only open pull requests with the `preview:enabled` label can be previewed, and a push removes it: a maintainer adds it back once they have reviewed the new commits.

### Signing in locally

登录（用于仪表板和聊天记录）需要 GitHub OAuth App：在 [github.com/settings/applications/new](https://github.com/settings/applications/new) 创建一个应用，将回调 URL 设为 `http://localhost:3000/api/auth/callback/github`，然后在 `.env` 中设置 `NUXT_OAUTH_GITHUB_CLIENT_ID` 和 `NUXT_OAUTH_GITHUB_CLIENT_SECRET`。

### Add a Nuxt Template

To list a Nuxt template, add a file in the [./content/templates](./content/templates) directory.

Make sure to start the development server in order to generate the screenshot for the template and go to http://localhost:3000/templates to see the result.

If you want to update the url where we take the automated screenshot, use the `screenshotUrl` property.

To regenerate the image, delete the generated one in `public/assets/templates`.

## Production

Build the application for production:

```bash
pnpm build
```

### MCP Toolkit 预览版

Toolkit 依赖固定到 [#454 的 1.0 预览版本](https://github.com/nuxt-modules/mcp-toolkit/pull/454)（提交 `9cfbb1f`），该版本会追踪 MCP 消息以支持 Vercel 的 MCP 可观测性。对应的 Nitro 运行时预览版本由包本身固定。此分支会先测试该预览版本，再切换到已发布的 beta 版。预览版通过 URL 引用 Nitro 运行时，因此此分支在 `pnpm-workspace.yaml` 中关闭了 `blockExoticSubdeps`；固定版本移除时请一并去掉该设置。

```bash
pnpm install --frozen-lockfile
pnpm dev
```

公共服务器的 Server Card 位于 `/mcp/server-card`，并列在 `/.well-known/ai-catalog.json` 中；访问 `/.well-known/mcp/server-card.json` 会重定向到该卡片。管理服务器不公开 Server Card。管理工具和提示词独立放在 `server/mcp-admin` 中，由 `nuxt.config.ts` 中配置的 `admin` 服务器发现。各服务器都在自己的 `index.ts` 中保存元数据和指引。管理服务器的入口文件也定义了身份验证。

### 管理 MCP 的 OAuth

用户用 GitHub 账户连接到 `/mcp/admin`。该端点本身也是授权服务器（由 `server/mcp-admin/index.ts` 中的 `accounts()` 提供）：读取 Better Auth 会话并签发只在 `/mcp/admin` 上有效的令牌。MCP 客户端通过 `401` 身份验证质询发现它，注册自己或使用 HTTPS 客户端 ID 元数据文档（CIMD），然后打开 `/mcp/admin/oauth/authorize`。已登录但不具备管理员身份的用户会在该处被拒绝；管理员在 `/oauth/authorize` 批准客户端，未登录的用户先批准，再前往 `/login`。客户端使用 PKCE 兑换授权码，拿到有效期 10 分钟的访问令牌和刷新令牌。如果 30 天没有刷新，授权就会失效。每次请求都会检查管理员身份，取消管理员权限即可撤销访问：服务器不存储授权记录，因此没有需要逐项撤销的授权列表。

工具和提示词声明 `scopes`：`admin:chats` 用于聊天记录和投票，`admin:templates` 用于模板检查，`admin:analytics` 用于其他所有功能。客户端信息、授权码及令牌使用 toolkit 从 `NUXT_APP_SECRET` 派生的密钥加密，因此更改该密钥会使所有 MCP 客户端退出登录。CIMD 客户端可以用 `private_key_jwt` 进行身份验证。Nuxi 代理没有用于登录的账户，且需要运行定时任务，因此会改用 `NUXT_MCP_ADMIN_TOKEN`。这是服务令牌，该端点在所有管理员作用域内都接受它。在本机运行 `pnpm dev` 并将客户端连接到 `http://localhost:3000/mcp/admin`，然后把 `NUXT_ADMIN_GITHUB_LOGINS` 设为你的登录名。

公共工具和资源使用 Nitro 的原生缓存函数，沿用各自原有的 10 分钟、30 分钟或 1 小时有效期。缓存键包含请求来源和解析后的参数。公共端点无需 MCP 客户端凭据。

### Running Evals for the MCP Server

To run the evals for the MCP server, follow these steps:

1. **Ensure your development server is running**  
   Start the local Nuxt development server:
   ```bash
   pnpm dev
   ```

2. **Create an AI Gateway API key**  
   Go to https://vercel.com/ai-gateway and create an API key.
   Add the following variable to your `.env` file (replace `sk-...` with your actual key):
   ```
   AI_GATEWAY_API_KEY=<your-api-key>
   ```

3. **Run the evals**  
   You can execute the evals from the command line:
   ```bash
   pnpm eval
   ```

   它们通过 `vitest.eval.config.ts` 由 Vitest 运行，因此 `pnpm test` 不会拾取这些测试。通过设置 `MCP_URL` 可以评估其他部署。

## Nuxi (Eve agent)

Nuxi lives in [`layers/nuxi/`](./layers/nuxi/) — Eve runtime (`agent/`), UI, and internal APIs in one layer. The agent only runs with `pnpm dev:full` (in the default `pnpm dev` ui-only mode, the Eve runtime is not spawned and the chat UI shows a disabled state). For local development:

```bash
# Required — Vercel AI Gateway key for the agent model
AI_GATEWAY_API_KEY=<your-api-key>

# Required — shared secret between the Nuxt app and Eve runtime
INTERNAL_API_SECRET=$(openssl rand -base64 32)

# Optional — canonical site URL for MCP + internal API callbacks
NUXT_PUBLIC_SITE_URL=http://localhost:3000

pnpm dev:nuxi
```

Eve TUI only (no Nuxt UI): `pnpm nuxi`. Symlink the root `.env` / `.env.local` into `layers/nuxi` so Eve picks them up. Set `NUXI_CLI_ADMIN=1` for admin tools (ignored when `VERCEL_ENV=production`). For **web chat** admin without being on the Nuxt core team, set `NUXT_ADMIN_GITHUB_LOGINS=your-github-login` and sign in with GitHub (also ignored in production — use Global Config `admin.githubLogins` there). Point at a running site with `pnpm nuxi -- http://localhost:3000`.

On Vercel, configure **both** the `web` and `eve` services (`vercel.json`) with the same `INTERNAL_API_SECRET`, `AI_GATEWAY_API_KEY`, and database env vars.

## License

[MIT License](./LICENSE)
