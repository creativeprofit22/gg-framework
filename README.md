<h1 align="center">
  <img src="gg-app/installer/logo.png" alt="" width="96"><br>
  GG Coder
</h1>

<p align="center">
  <strong>Finish coding tasks faster with fewer tokens.</strong><br>
  GG Coder is an optimized AI framework with a desktop app and a CLI.
</p>

<p align="center">
  <a href="https://github.com/KenKaiii/gg-framework/releases/latest"><img src="https://img.shields.io/github/v/release/KenKaiii/gg-framework?style=flat&amp;label=Download&amp;labelColor=1d62b5&amp;color=e4f2ff" alt="GG Coder desktop release"></a>
  <a href="https://github.com/KenKaiii/gg-framework"><img src="https://img.shields.io/github/stars/KenKaiii/gg-framework?style=flat&amp;label=Stars&amp;labelColor=1d62b5&amp;color=e4f2ff" alt="Star GG Coder on GitHub"></a>
  <a href="https://github.com/KenKaiii/gg-framework/releases"><img src="https://img.shields.io/github/downloads/KenKaiii/gg-framework/total?style=flat&amp;label=App%20downloads&amp;labelColor=1d62b5&amp;color=e4f2ff" alt="Desktop app downloads"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.pt-BR.md">Português</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a>
</p>

<p align="center">
  <img src="docs/art/code.png" alt="GG Coder in Code mode with a new session in the gg-coder project" width="100%">
</p>

<p align="center">
  <a href="https://github.com/KenKaiii/gg-framework/releases/latest"><img src="https://img.shields.io/github/v/release/KenKaiii/gg-framework?style=for-the-badge&label=Download&color=b0b6ff" alt="GG Coder desktop release"></a>
  <a href="https://github.com/KenKaiii/gg-framework"><img src="https://img.shields.io/github/stars/KenKaiii/gg-framework?style=for-the-badge&label=Stars&color=yellow" alt="Star GG Coder on GitHub"></a>
  <a href="https://github.com/KenKaiii/gg-framework/releases"><img src="https://img.shields.io/github/downloads/KenKaiii/gg-framework/total?style=for-the-badge&label=App%20downloads&color=2ecc71" alt="Desktop app downloads"></a>
  <a href="https://www.npmjs.com/package/@kenkaiiii/ggcoder"><img src="https://img.shields.io/npm/dm/@kenkaiiii/ggcoder?style=for-the-badge&label=CLI%20downloads&color=2ecc71" alt="ggcoder npm downloads per month"></a>
  <a href="https://www.npmjs.com/package/@kenkaiiii/ggcoder"><img src="https://img.shields.io/npm/v/@kenkaiiii/ggcoder?style=for-the-badge&label=CLI&color=blue" alt="ggcoder npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg?style=for-the-badge" alt="AGPL-3.0 License"></a>
  <a href="https://youtube.com/@kenkaidoesai"><img src="https://img.shields.io/badge/YouTube-FF0000?style=for-the-badge&logo=youtube&logoColor=white" alt="YouTube"></a>
  <a href="https://www.skool.com/kenkai"><img src="https://img.shields.io/badge/Skool-Raid%2B-b0b6ff?style=for-the-badge" alt="Raid+ on Skool"></a>
  <a href="https://www.kenkais.com"><img src="https://img.shields.io/badge/Website-kenkais.com-b0b6ff?style=for-the-badge" alt="kenkais.com"></a>
</p>

GG Coder is a desktop coding agent that gets more out of the AI subscription you already pay for.

<!-- prettier-ignore-start -->
> [!TIP]
> **Want the step-by-step guide?**
> - **Raid+:** land your first paying client in 90 days or your money back, plus private tools you won't find anywhere else: [skool.com/kenkai](https://www.skool.com/kenkai)
> - **Want it built for you?** [work.kenkais.com](https://work.kenkais.com/)

> ⭐ **If GG Coder saves you time or money, give it a star.** It's the main way other developers find it.
<!-- prettier-ignore-end -->

## Why GG Coder

**Cause the other agents piss me off.**

A new interface around the same agent still sends the same prompts. GG Coder has its own [agent loop](packages/gg-agent/README.md) and [coding engine](packages/gg-engine/README.md). You can build on both without the desktop app.

### Switch models, keep your workflow

When a better model comes along, you shouldn’t have to switch apps or rebuild your setup. In the same GG Coder project, you can plan a feature with Claude, review the diff with GPT, or run a local model.

Put your test commands in the project instructions, turn your release checklist into a skill, and connect your issue tracker through MCP. That setup stays with you when you change providers.

### How GG Coder saves tokens and time

Take a one-line fix. The model needs to know how to read and edit a file. It doesn’t need instructions for every tool it might ever use. GG Coder loads specialized tools on demand and keeps the start of the prompt stable so providers can reuse cached tokens.

<img src="docs/art/readme-usage.webp" alt="Example: over four requests, 100 tokens of built-in instructions per request add up to 400 tokens, compared with 4,000 for a 1,000-token prompt." width="100%">

We measured **time to a correct result**, not tokens per second. In our November 2026 benchmark, 20 agents ran the same seven tasks on Claude Haiku 5.5. GG Coder finished fastest and had the lowest cost.

<img src="docs/art/readme-race.webp" alt="Same task, same model: GG Coder finishes in 102 s for $0.014, Claude Code takes 142 s and $0.037" width="100%">

<details>
<summary>View all 20 agents and how we tested them</summary>

| Agent              | Time to finish | Usage           |
| ------------------ | -------------- | --------------- |
| **GG Coder**       | **102 s**      | **$0.014**      |
| Codewhale          | 112 s (+10%)   | $0.022 (+58%)   |
| Goose              | 132 s (+29%)   | $0.020 (+46%)   |
| GitHub Copilot CLI | 136 s (+33%)   | $0.025 (+83%)   |
| Kimi Code          | 138 s (+36%)   | $0.024 (+74%)   |
| Claude Code        | 142 s (+39%)   | $0.037 (+169%)  |
| ForgeCode          | 155 s (+52%)   | $0.042 (+204%)  |
| Dirac              | 160 s (+57%)   | $0.029 (+114%)  |
| Crush              | 165 s (+62%)   | $0.037 (+173%)  |
| Factory Droid      | 167 s (+64%)   | $0.025 (+83%)   |
| Mistral Vibe       | 169 s (+66%)   | $0.036 (+164%)  |
| DeepSeek-Reasonix  | 170 s (+67%)   | $0.027 (+99%)   |
| Oh My Pi           | 170 s (+67%)   | $0.031 (+123%)  |
| Xum                | 172 s (+69%)   | $0.041 (+203%)  |
| Docker Agent       | 173 s (+70%)   | $0.021 (+51%)   |
| Qwen Code          | 177 s (+74%)   | $0.049 (+257%)  |
| Prime Agent        | 190 s (+86%)   | $0.029 (+111%)  |
| Hermes Agent       | 190 s (+87%)   | $0.027 (+100%)  |
| Deep Agents        | 201 s (+97%)   | $0.041 (+198%)  |
| jcode              | 380 s (+274%)  | $0.178 (+1196%) |

<sub>Table: one full race on 4 November 2026. 20 agents, each on a current stable release (GG Coder v0.102.0), 7 tasks, 5 runs each (700 runs), all on Claude Haiku 5.5 with the same thinking setting. Every agent got the same prompts and a fresh copy of the project each run, and ran bare, GG Coder included: its own built-in prompt and tools, with no skills, plugins, MCP servers or custom instructions. The tasks use small test projects plus one question about Vite's codebase (v8.3.5), so no agent works on its own code. A run counts only if hidden tests pass or the answer is correct.</sub>

</details>

> ⭐ **If GG Coder saves you time or money, give it a star.** It's the main way other developers find it.

## Also included

- **Your subscriptions.** Claude, ChatGPT, Kimi Code, MiniMax and MiMo plans, any API key, or local models.
- **Ship it properly, even as a beginner.** Coding is only part of it. One-click checks for security, compliance, data safety, accessibility, tests and more, so you don't need to know what to ask for.
- **Play:** one channel for all your projects. Its captain hands each job to a coder in the right project, watches your CI and pull requests, and stops for your approval before anything risky.
  <br><img src="docs/art/readme-play.webp" alt="A Play channel: the captain hands the fix to a coder, asks before pushing, then reports back" width="100%">
- **GG Goals:** hand over a whole goal; a team of workers sees it through.
- **Chat:** conversations that remember context.
- **GG Motion:** turns your ideas into videos.
- **GG Coder for iPhone:** your agents in your pocket. Answer, approve and stop them from anywhere. [Join the beta on TestFlight](https://testflight.apple.com/join/gHGMuU1K).

## Get started

1. Install GG Coder:

   **macOS (Apple Silicon):** [Download the latest release](https://github.com/KenKaiii/gg-framework/releases/latest) and open the `.dmg`.

   **Windows:** [Download the latest release](https://github.com/KenKaiii/gg-framework/releases/latest) and run the `.exe` installer.

   **Linux (x86_64):** [Download the latest release](https://github.com/KenKaiii/gg-framework/releases/latest) and install the `.deb` (`sudo apt install ./GG*.deb`) or `.rpm` (`sudo dnf install ./GG*.rpm`).

   **Development:** With Node.js 22 or newer, pnpm 10 (the repo pins `pnpm@10.17.1`; `corepack enable` picks it up), and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) installed:

   ```bash
   git clone https://github.com/KenKaiii/gg-framework.git
   cd gg-framework
   pnpm install
   pnpm build
   pnpm --filter gg-app prebundle   # stage Node and bundle the sidecar the app runs
   pnpm --filter gg-app tauri dev
   ```

2. Open the app, connect your AI provider, and pick Play, Code, Chat, Goals or Motion.

3. Check your changes (from the repo root):

   ```bash
   pnpm check          # typecheck every package
   pnpm lint           # ESLint
   pnpm format:check   # Prettier, read-only
   pnpm test           # full test suite
   ```

   For app-only work, `pnpm --filter gg-app check`, `lint` and `test` are quicker. See [gg-app/README.md](gg-app/README.md).

### Optional settings

Nothing needs an `.env` file: you sign in to providers inside the app. These environment variables are optional overrides:

| Variable                                                                   | What it does                                                                                                     |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `GG_AGENT_DIR`                                                             | Absolute path for settings, sessions and logins. Defaults to `~/.gg`.                                            |
| `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_BASE_URL`, `AZURE_OPENAI_DEPLOYMENT` | Azure OpenAI connection. The base URL must be a full `https` Responses endpoint.                                 |
| `AZURE_OPENAI_MODEL_ID`                                                    | Optional model name to show for the Azure deployment.                                                            |
| `GGCODER_GEMINI_OAUTH_CLIENT_ID`, `GGCODER_GEMINI_OAUTH_CLIENT_SECRET`     | Use your own Google Cloud OAuth client for Gemini sign-in instead of the built-in one.                           |
| `QWEN_CLOUD_TOKEN_PLAN_KEY`                                                | Qwen Cloud Token Plan key (`sk-sp-…`) for the standalone CLI. The desktop app stores its key in the app instead. |

## This Local Fork

This checkout is a local fork of [KenKaiii/gg-framework](https://github.com/KenKaiii/gg-framework) that carries its own fixes. It builds as a separate app, **GG Coder Local Fork**, so it never overwrites the official install, and it doesn't use the official update feed.

- Build the fork's installer: `pnpm app:build:local-patched`
- Pull in upstream changes and keep the local fixes: `pnpm app:update:local-fixes` (checks only by default; it never pushes unless you pass `--push`)

How updates and protected branches work is in [gg-app/LOCAL_FIXES.md](gg-app/LOCAL_FIXES.md).

## Build with the framework

<a href="https://www.npmjs.com/package/@kenkaiiii/ggcoder"><img src="https://img.shields.io/npm/v/@kenkaiiii/ggcoder?style=flat&amp;label=CLI&amp;labelColor=1d62b5&amp;color=e4f2ff" alt="ggcoder npm version"></a>
<a href="https://www.npmjs.com/package/@kenkaiiii/ggcoder"><img src="https://img.shields.io/npm/dm/@kenkaiiii/ggcoder?style=flat&amp;label=CLI%20downloads&amp;labelColor=1d62b5&amp;color=e4f2ff" alt="ggcoder npm downloads per month"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-e4f2ff?style=flat&amp;labelColor=1d62b5" alt="AGPL-3.0 License"></a>

Want the engine without the desktop app? Use the same packages in your own apps. Install just what you need.

- [**@kenkaiiii/gg-ai**](packages/gg-ai/README.md): Connect to AI providers and stream responses.
- [**@kenkaiiii/gg-agent**](packages/gg-agent/README.md): Build agents that use your tools and work through tasks.
- [**@kenkaiiii/gg-core**](packages/gg-core/README.md): Model selection, authentication, and local model discovery.
- [**@kenkaiiii/gg-engine**](packages/gg-engine/README.md): The coding agent, sessions, and tools behind the app and CLI.
- [**@kenkaiiii/gg-protocol**](packages/gg-protocol/README.md): Types for the app's HTTP contract with the engine.
- [**@kenkaiiii/ggcoder**](packages/ggcoder/README.md): The command-line app.

For your own agent, start here:

```bash
npm install @kenkaiiii/gg-ai @kenkaiiii/gg-agent
```

The package links above cover setup and usage. Licensed under AGPL-3.0: you can build on it, and if you distribute your changes or run them as a network service, you share their source under the same license.

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) before you start.

## Learn with me

[YouTube](https://youtube.com/@kenkaidoesai) · [Raid+](https://www.skool.com/kenkai) · [kenkais.com](https://www.kenkais.com)

Want to make money with AI? **[Raid+](https://www.skool.com/kenkai)**: land your first paying client in 90 days or your money back, plus private tools you won't find anywhere else.

Want it built for you? **[work.kenkais.com](https://work.kenkais.com/)**

## Star history

<a href="https://star-history.com/#KenKaiii/gg-framework&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=KenKaiii/gg-framework&amp;type=Date&amp;theme=dark">
    <img alt="GG Coder star history chart" src="https://api.star-history.com/svg?repos=KenKaiii/gg-framework&amp;type=Date">
  </picture>
</a>

<p align="center">If GG Coder is useful to you, ⭐ star the repo so more people find it.</p>
