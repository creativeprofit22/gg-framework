import releaseNotesJson from "./local-release-notes.json";

export interface LocalReleaseNotes {
  schemaVersion: 1;
  date: string;
  label: string;
  // Titles go into the installer manifest only; the What's New window shows a flat list.
  sections: Array<{ title: string; items: string[] }>;
}

/**
 * User-facing release notes for the Local Fork. Prepend an entry whenever a
 * genuinely user-facing local change ships. IDs are immutable after shipping:
 * changing or reusing one can hide unread notes for existing users.
 */
export interface LocalChangelogEntry {
  /** Stable release identifier. Never change after shipping. */
  id: string;
  /** Short display label for this local release. */
  label: string;
  /** Release date, ISO `YYYY-MM-DD`. */
  date: string;
  /** One cohesive bullet per user-facing change. */
  items: string[];
}

function requireCurrentReleaseNotes(value: unknown): LocalReleaseNotes {
  const note = value as Partial<LocalReleaseNotes> | null;
  if (
    !note ||
    note.schemaVersion !== 1 ||
    typeof note.date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(note.date) ||
    typeof note.label !== "string" ||
    !Array.isArray(note.sections) ||
    note.sections.length === 0 ||
    !note.sections.every(
      (section) =>
        section &&
        typeof section.title === "string" &&
        section.title.length > 0 &&
        Array.isArray(section.items) &&
        section.items.length > 0 &&
        section.items.every((item) => typeof item === "string" && item.length > 0),
    )
  ) {
    throw new Error("Invalid Local Fork release notes");
  }
  return note as LocalReleaseNotes;
}

export const CURRENT_LOCAL_RELEASE_NOTES = requireCurrentReleaseNotes(releaseNotesJson);

/** Newest first. Maintained only by the Local Fork release flow. */
export const LOCAL_CHANGELOG: LocalChangelogEntry[] = [
  {
    id: "local-2026-12-27-feature-map-tested-files",
    label: CURRENT_LOCAL_RELEASE_NOTES.label,
    date: CURRENT_LOCAL_RELEASE_NOTES.date,
    items: CURRENT_LOCAL_RELEASE_NOTES.sections.flatMap(({ items }) => items),
  },
  {
    id: "local-2026-12-26-fix-all-long-checks-live-preview",
    label: "Fix all waits for your long tests, and the live preview keeps up",
    date: "2026-12-26",
    items: [
      "`Fix all` now gives big test suites time to finish. A check can run for up to `2 hours` instead of `15 minutes`, as long as it keeps printing something. One that goes quiet for `15 minutes` is treated as stuck and stopped.",
      "When a check gets stuck before the first fix, `Fix all` stops there and names it, so you know what to sort out first. It used to run the same check again. It also closes the programs a stopped check started in the background.",
      "The live preview no longer waits forever when your command opens an app and leaves it running. It shows the result a couple of seconds after the command ends, and your app stays open.",
      "GG keeps its own private settings to itself. Your project's checks, preview commands, git hooks and GitHub commands no longer see them.",
      "GG's design check now spots two more tired looks: a heading with one word in bold or colour, and an orange-red accent on a near-black page.",
    ],
  },
  {
    id: "local-2026-12-25-stop-tasks-fix-all-checks",
    label: "Stop really stops your tasks, and Fix all checks more of your code",
    date: "2026-12-25",
    items: [
      "`Stop` in the `Tasks` panel now ends everything a task started. A dev server used to be able to keep running after the command that launched it had closed, or when your Windows PC was busy.",
      "You can trust what the `Tasks` panel tells you. The key reads `Stopping…` until the task has ended, a task that couldn't be stopped no longer claims it was, and one you or GG stopped on purpose shows as `Stopped` instead of failed. In split panes, `Stop` always reaches the task in the pane you clicked.",
      "`Fix all` now works in more projects. It can use the lint and test commands in your `Makefile` or `justfile`. Where code has no lint or tests, it can check just the syntax, and it tells you how many fixes to look over before you merge.",
      "`Fix all` keeps stray edits out of its commits. A check that changes your files is undone and left out of the run, and a fix that no check covers is set aside for you instead of being committed.",
    ],
  },
  {
    id: "local-2026-12-24-azure-removed-saved-models",
    label: "Azure OpenAI is gone, and your Qwen Cloud default sticks",
    date: "2026-12-24",
    items: [
      "`Azure OpenAI` is no longer a connection you can add. If you had set it up, GG clears the saved key and settings from this computer when the app starts. Your other connections stay as they are.",
      "Pick a `Qwen Cloud` model and it stays your default. GG used to forget the choice and go back to `Anthropic` the next time it read your settings.",
      "Helper agents can pick up where they left off, even if they were using a connection that's since been removed. They carry on with the model your chat is using.",
      "In the terminal, `ggcoder` now accepts `OpenCode` as a provider and notices when `Hugging Face` is the one you're signed in to.",
    ],
  },
  {
    id: "local-2026-12-23-dark-workbench-status-strip",
    label: "A workbench home for the dark theme, and one status strip for every run",
    date: "2026-12-23",
    items: [
      "Start your day at the workbench. In the dark theme, Code's start page is now a clock with `Today's focus` written on it, above three pinned suggestion cards. The line comes from `Today's focus` in your project's `Notes`, so change it there and the clock follows. The hands are decoration and always sit at ten past ten.",
      "The dark sidebar reads like a ledger. A brass label at the top names your project, and every project's sessions sit below it in one list with a thin line between days. Click the label for `New session`, `All sessions`, your other projects, `Home` and `What's new`.",
      "Turn a knob to change mode. In the dark theme the modes are a list of names beside a knob that turns to the one you pick and lights its lamp. Set `Motion` to `Still` in `Settings` and the knob changes without turning.",
      "Follow a run on one line. The strip above the message box shows what GG is doing now, the time, the tokens and the plan step you're on. Click the arrow at its end to unfold `Done`, `Now` and `Next`, the plan and every update, and press `Esc` to fold it away. It replaces the progress card and the separate tool panel, in both themes.",
      "Your panes get more room. On Windows, the empty strip across the top of the workspace is gone, the lines between panes are thinner but just as easy to drag, and the key that hides the sidebar now sits at the top of the rail (`Ctrl+B` still works).",
      "Open a session and its chat appears right away, while the rest loads. If GG is still working there, you'll see what it's doing too.",
      "Swapping panes works again when a menu you've already closed used to block it. Long menus now scroll and open in the right place when the app is zoomed, and panes no longer show a stray scrollbar.",
    ],
  },
  {
    id: "local-2026-12-21-upstream-01630-claude-56-progress",
    label: "Upstream 0.163.0: Claude 5.6, live progress in every pane and a dial you can rearrange",
    date: "2026-12-21",
    items: [
      "Everything upstream added through `0.163.0` is here: `Claude Opus 5.6` and `Claude Sonnet 5.6`, the latest `5` tool calls kept in view with `Show latest 5` to tuck earlier ones away, and plan summaries that keep their bold text, lists and code. The `Upstream` tab tells the full story.",
      "`Claude Opus 5.6` and `Claude Sonnet 5.6` always think, so their `Reasoning` slider runs from Low to Max with no Off stop. Turn it down for a quick fix or up for the really tough stuff.",
      "Follow a long Code run without reading every tool call. After 30 seconds, a card above the pane's status row shows `Done`, `Now` and `Next`, and each split pane shows its own.",
      "Each session keeps its own model, `Reasoning` level and unsent draft. Switch to another session and back, in any pane, and you'll find them as you left them.",
      "Put your favorite mode first. Drag a stop on the clockwork dial up or down, or focus one and press `Alt` with an arrow key, and GG remembers the order. The dial itself looks the same.",
      "When your pull request is merged and you're still on its branch, a line above the message box says so. `Switch to` opens the `Git` panel so you can change branch, and `×` hides the line. As always in your Local Fork, a switch with uncommitted changes is refused, so your edits never move to another branch: commit or stash them first.",
    ],
  },
  {
    id: "local-2026-12-20-upstream-01590-tools-onboarding",
    label:
      "Upstream 0.159.0: the Tools key, a guided first start and What's new on the rail, with your panes kept",
    date: "2026-12-20",
    items: [
      "Everything upstream added through `0.159.0` is here: a guided first start with `Yaa` that lets you skip sign-in and look around first, `Send now`, `Send next` and `Edit` on every queued message, code cards with line numbers plus `Wrap` and `Copy` keys, and `Search` and `New session` right at the top of the sidebar. The `Upstream` tab tells the full story.",
      "The `Tools` key sits on every pane's bottom row, beside `⋯`. It holds GG's own switches: `Autopilot`, `TLDR` for short answers in every Code session, and `Double-check`, which turns Enter in an empty message box into a question asking GG whether everything you asked for is really done. `Autopilot` and `TLDR` wait while a run is going; `Double-check` never does.",
      "`What's new` now has its own gift key on the rail, just above `Settings`, so these notes are one click away from any pane.",
      "Your workspace works the way it did. Split panes, sessions that open in the pane you're using, the `Commit` key, the Deck's `Git` panel and the `Opportunities` dial in the message box all stay, and the rail leaves out upstream's `Play` key because panes have no Play room.",
      "The `Feature map` holds together when a check goes wrong. A finding that's too long or badly formed is trimmed or skipped on its own, instead of leaving you with an empty map.",
      "On Windows, GG now finds tools you installed after opening the app, such as `bun`, `cargo` or `npm` globals. It reads your saved PATH, the list of folders Windows searches for programs, rather than only the one the app started with.",
      "The clockwork theme keeps its look through upstream's restyle. Code still sits on brass-edged plates with the file name on a brass tab, and `Usage` stays on the left of the bottom row so it never hides under the attach key. Trophies and XP are gone, as upstream retired them.",
    ],
  },
  {
    id: "local-2026-12-12-roadmap-removal-mark-done",
    label: "Agents can tidy your Roadmap with your say-so, and Mark done stops getting stuck",
    date: "2026-12-12",
    items: [
      "Your agent can now suggest archiving or deleting Roadmap phases, but nothing goes until you agree. The suggestion opens as a review listing the `Phases to archive` or `Phases to delete`, with `Reject` beside the button that carries it out, and it warns you if the Roadmap changed since it was written. Agents also can no longer edit your Project Notes files behind your back, in the app or in the terminal, so every Roadmap change goes through a review like this.",
      "`Mark done` works when it should. It's no longer blocked by a leftover link to a session that has already stopped, and it now waits only while a session somewhere else is genuinely still working on that phase.",
      "Deleting or restoring a phase no longer fails just because something else in your Notes changed at the same moment: it picks up the latest version and tries again, and only stops if that same phase was changed in the meantime.",
    ],
  },
  {
    id: "local-2026-12-12-clockwork-edit-gates",
    label: "A clockwork workshop for the dark theme, and edit gates for your projects",
    date: "2026-12-12",
    items: [
      "The dark theme is now a clockwork workshop. The window sits in a brass and gunmetal case, dialogs slide out as mahogany drawers with a brass close pull, `Notes` opens as a leather logbook with a ribbon on your bookmarked chapter, `Settings` reads like a workshop manual with real switches, and code in your chats sits on brass-edged enamel plates. The light theme stays exactly as it was.",
      "You can see your agent working at a glance. A small escapement in the status row ticks through each stage of a run and lights a cyan gem while it works, and the message box now has a dispatch bar with the model picker, a send lever and a gauge that shows how full the conversation's memory is (hover it for `Context used`). Turn the movement down or off with `Motion` and `Motion speed` in `Settings`.",
      "Projects can now protect their own files. If a project has its own check you've approved for edits, your agent runs it before changing the files it guards, and a short note in the chat tells you while it waits. Switch it off any time with `Project edit gates` in `Settings`; if that setting can't be saved, the switch now says so instead of pretending it worked.",
      "A Roadmap phase that got stuck because its link to a session came apart can be picked back up again: confirm a takeover and the link is repaired, instead of the phase staying locked.",
    ],
  },
  {
    id: "local-2026-12-03-upstream-01330-fix-all-panes",
    label: "Upstream 0.133.0: Fix all in every pane, times in your chats and a safety-net trash",
    date: "2026-12-03",
    items: [
      "Everything upstream added through `0.133.0` is here: `Fix all`, which works through the Feature map's findings on its own branch in its own folder while you keep coding; quiet time markers like `Started` and `3 hours later` in every chat; your subscription usage as a ring in the icon rail; an activity bar that remembers where a run was when you switch back; and a `Live preview` that refreshes itself. The `Upstream` tab tells the full story.",
      "`Fix all` works pane by pane. Start it from any pane's `Map`, and every pane on that project shows the same `Fixes` badge, so you can pause, resume or stop the run from whichever pane you're in. `Open` switches only the pane you're using into the run's session. Your project folder, your branch and your other panes stay free the whole time.",
      "If you send a message in a folder where `Fix all` is still working, the pane now says plainly that it wasn't sent and that you should pause the run first, instead of leaving you unsure whether it went through.",
      "The run's folder lives with the rest of your Local Fork data, never in the official app's, and it no longer shows up in the sidebar as a project of its own: an opened run is listed under the project it's fixing. `Fix all` also starts on Windows when your Feature map file only looks changed because of line endings, instead of stopping with \"nothing to commit\".",
      "Cleanup now has a safety net. Code sessions past your keep-for setting and stale uploads go to a `7-day` trash instead of being deleted, so anything removed by mistake can still come back. Chat conversations untouched for 30 days are now tidied into that same trash too, which the Local Fork didn't do before. All of it stays inside the Local Fork's own data folder.",
      "Plan approvals stay in reach. A finished plan now opens with `Approve` and `Feedback` showing right away; if the plan ever fails to reach the pane, it's read back from the saved plan when the run ends; and with the sidebar hidden or the window narrow, the buttons no longer slide out of view.",
      "Your branch rules are unchanged: the branch switcher still won't switch while an agent in that folder is working, and windows still don't move into their own worktrees, so there's no worktree list on Home.",
    ],
  },
  {
    id: "local-2026-12-02-upstream-01301-feature-map-ship",
    label:
      "Upstream 0.130.1: the Feature map in every pane, pull request cards and one-click shipping",
    date: "2026-12-02",
    items: [
      "Everything upstream added through `0.130.1` is here, except moving windows into their own worktrees: the `Feature map` that draws your project as a map of what needs fixing, a card in the chat for every pull request with `Ship it` and `Request changes`, `Pinned` items you can drag into any order (or move with `Alt+Up` and `Alt+Down`), and session lists you can page with `Show more` and search by title. The `Upstream` tab tells the full story.",
      "Your pane keeps one `Commit` key, and it runs your own `/commit` (or `/setup-commit` if you have none yet), so your rules decide how changes are grouped, checked and pushed. While it shows, upstream's ship key beside it only appears when there is something to push or pull, or something blocking a push, so the two never offer the same thing. A project with no commit command at all gets the ship key's own `Commit` instead, with a commit message written for you.",
      "Pull request cards and shipping work in every pane: each card checks GitHub through its own pane, `Request changes` puts the pull request's name in that pane's message box, `Ship it` tells that pane's agent to merge it, and the ship key pushes, pulls or commits in the project that pane is working in. It also waits while any other pane in the same project is still working.",
      "Every chat pane now has its own `Map` key and its own Feature map, showing that pane's project. When the pane is wide enough the map opens beside its chat, and you can drag the divider to resize it; in a narrow pane it covers just that pane, so the panes next to it keep their room. `Esc` closes only the map in the pane you're using.",
      "Updates stay on your Local Fork path. The sidebar's `Update ready` key and its link to the official download never appear here, so the reviewed local update on Home remains the only way to update.",
    ],
  },
  {
    id: "local-2026-12-01-upstream-01240-studio-panes",
    label: "Upstream 0.124.0: the new Studio look, with your split panes kept",
    date: "2026-12-01",
    items: [
      "Everything upstream added through `0.124.0` is here: the new `Studio` look with a session sidebar that shows every project and session at a glance, live marks for what is working, done or unread, a draft that stays with each session, and the new Home with its turning ASCII crystal. Hide the sidebar with `Cmd/Ctrl+B` when you want more room.",
      "Your split panes now live inside the Studio window. Each pane keeps its own title row with `New`, `Notes`, `Tasks`, `Preview`, `Initialize Git` or `Commit`, and the `Opportunities` dial in its message box, so every pane still works on its own.",
      "Click a session in the sidebar and it opens in the pane you are working in. If that session is already open in another pane, GG jumps to that pane instead of opening it twice.",
      "In a narrow window your panes stack top to bottom. Two panes share the height; with three or more, the pane you are using takes the room and the others fold down to their title row, so nothing gets squeezed into a sliver.",
      "Long windows like `Settings` now fit on screen and scroll inside, so their title and close button never slip off the top, and dialog buttons wrap instead of running off the edge in a narrow pane.",
    ],
  },
  {
    id: "local-2026-11-30-kie-image-generation",
    label: "Make images with kie.ai, with spending limits you control",
    date: "2026-11-30",
    items: [
      "Your agent can now make images with `kie.ai` as well as OpenAI. Add your kie.ai key under `AI Providers` in the `Image and video` card, and GG checks your balance once so you know it works. Ask your agent which image models are available and it lists them with the choices each one offers, then checks your request before anything is sent, so a bad setting doesn't cost you credits.",
      "While an image is being made, its card shows where the job is and roughly how long it usually takes, and stays accurate if you close and reopen the chat. When it finishes, the card shows how long it took, the credits it used and the job id, so you can follow up with kie.ai if something goes wrong.",
      "Keep your spending in check with `Spending limits` in the kie.ai window. Turn on `Limit kie.ai spending`, set a `Daily credit limit`, a `Minimum balance`, or both, and GG stops sending new kie.ai requests once either is reached. Limits stay off until you turn them on. Your kie.ai credits also show in the `Usage` panel and stay up to date in every chat after you save or remove your key.",
      "Smoother everyday use: `Cancel` in the sign-in dialog no longer blocks your next sign-in attempt, and when your agent adds a big batch of repos to `Steroids`, it keeps going until it finishes instead of stopping after a few minutes. Refreshing `Steroids` is also faster, and it no longer misses repos that need indexing again.",
    ],
  },
  {
    id: "local-2026-11-28-upstream-01212-branch-guard",
    label: "Upstream 0.121.2, with cheaper long chats and safer branch switches",
    date: "2026-11-28",
    items: [
      "Everything upstream added through `0.121.2` is here, except giving each window its own worktree: long chats cost less when you steer your agent `mid-run`, the `Security audit` hunts the bugs that cost small teams money, your `Claude` sign-in shows files taking shape as they are written, GG runs on `Node 24` with a better PDF reader, and stuck requests give up after `5 minutes` instead of spinning forever. The `Upstream` tab tells the full story.",
      "Your Local Fork keeps its own branch switcher in the `Git` panel, because here several chats can share one window and one folder. To keep them safe, an agent can no longer switch branches by itself while another open chat, or the agent that started it as a helper, works in the same folder. It offers a separate worktree instead, or asks you first, so no chat's files change under it.",
      'When you are just asking questions or thinking out loud, your agent answers and stops: no surprise question card and no "want me to...?" nudge. When it really needs your call, it still gives a short answer first, then shows the question card.',
    ],
  },
  {
    id: "local-2026-11-23-upstream-01200-glm-54-browser",
    label: "Upstream 0.120.0, with GLM-5.4 and a real browser",
    date: "2026-11-23",
    items: [
      "Everything upstream added through `0.120.0` is here: `GLM-5.4`, testing your app in a real `browser`, `Continue with ChatGPT` for any account or workspace, and a calmer message box. The `Upstream` tab tells the full story.",
      "The activity bar now wears upstream's pixel icons and exact, rolling token count, while still leading with a plain word for what your agent is doing, like `Working`. And when your agent needs to ask you something, it gives a short answer of one to three sentences first, then shows the question card.",
    ],
  },
  {
    id: "local-2026-11-22-branch-switcher",
    label: "Switch and create branches right from the Git panel",
    date: "2026-11-22",
    items: [
      "Switch branches without leaving GG. Click the branch name at the top of the `Git` panel: your recent branches come first and `Search branches` finds the rest. GG never forces a switch. If your changes would clash, nothing changes, you see the files in the way, and `Commit first` is one click away. While a chat on the folder is working, switching waits so files don't change under it.",
      "Need a fresh branch? Type a new name in that same search box and pick `Create branch`. GG makes it and moves you onto it right away.",
      "When GG suggests changes to several Roadmap phases at once, you now review them together on one card. Edits show what changes in each phase before you `Apply` them, and moves show the new order before you `Move` the phases. Everything saves together or not at all, and if the Roadmap changed in the meantime, the card says so instead of saving.",
      "`Open on GitHub` now opens the branch you're on, and tells you when it hasn't been pushed yet. If you point your project at a different repo, GitHub links, counts and checks follow it, and the branch shown refreshes when you come back to the window.",
      "Smoother everyday use: editing a Notes task now wraps and grows like `New task` instead of scrolling sideways, picking a past session no longer fails after GG restarts a chat's engine, a failed Roadmap plan approval no longer leaves the phase stuck, Windows commands keep their backslashes, and file search stays quick even without extra search tools installed.",
    ],
  },
  {
    id: "local-2026-11-18-supa-drivah-built-in",
    label: "Supa Drivah comes built in",
    date: "2026-11-18",
    items: [
      "`Supa Drivah` now comes built in, so your agent can drive desktop windows and browsers without you adding anything. GG starts it in every project as long as the program is on your computer. Find it under Settings → `MCP`, where its row has a `Built-in` label and a `Use` switch to turn it off and back on.",
      "If Supa Drivah isn't on your computer, its row says so and tells you where to point GG at it instead of failing quietly. The `x` on its row hides it for good, and your own server with the same name can take its place.",
    ],
  },
  {
    id: "local-2026-11-18-upstream-01150-official-sign-ins-live-preview",
    label: "Upstream 0.115.0, with official sign-ins and Live preview",
    date: "2026-11-18",
    items: [
      "Signing in now goes through each company's official door. `Continue with ChatGPT` uses OpenAI's own sign-in, and you can add an OpenAI `API key` that steps in if your plan runs out. Claude Pro and Max run through the real `Claude Code`, which the app fetches for you. Kimi, xAI and Gemini connect with an `API key`. If you used an older sign-in, the app asks you once to reconnect.",
      "New models landed: `GPT-6.2 Astra`, `GPT-6.2 Sol`, `GPT-6.1 Terra` and `Claude Fable 5.2`. The model picker greys out anything your plan or keys don't cover and says what it needs.",
      "Meet `Live preview`. Open it from the top of your workspace and your running web app opens in your browser with GG's chat on the page, so you can right-click a button or heading and ask for a change.",
      "Stopping is one button. While GG or Ken is working, the send key turns into a red stop key, and when it's Ken it reads `Stop Ken`.",
      "`Autopilot` answers its own question cards and shows you what it picked. Anything that really needs you stays on the card with a one-line reason.",
      "Dark mode has a new `Obsidian` look, and your Home screen has a bigger crowd of critters.",
      "Long sessions re-read less. Old tool output is now cleared less often while your provider's cache is still warm, so more of each request comes from that cheaper cache.",
      "Image generation now needs an OpenAI `API key`, and `GG World` has been retired.",
      "`GPT-6.2 Astra` stays your OpenAI default, with the same Experimental Astra context option on the ChatGPT plan.",
      "Every queued message gets its own `x` right on its bubble. Messages queued from somewhere else, like before this pane opened, still show above the message box so you can cancel those too.",
      "`Qwen Cloud` still connects through its own setup, and `/add-dir` and `/remove-dir` still work as before.",
    ],
  },
  {
    id: "local-2026-11-05-upstream-01031-gifs-and-provider-brain",
    label: "Upstream 0.103.1, with GIFs and a brain for your providers",
    date: "2026-11-05",
    items: [
      "Your agent can make real animated `GIFs`. Ask for a frog walking or a rocket taking off and it draws every frame, stitches them into a looping GIF and plays it right in your chat. Once your `OpenAI` account is connected it already knows it can make images and GIFs, so no more hand-coded animations.",
      "Waiting on an image is fun now. A glowing dot board fills in as your picture develops, with a live progress pill, and one click starts a game of `Snake` while you wait.",
      "Every image in your chat has a `Save image` button in its corner. Click it, pick any folder, and the full-size original is yours.",
      "The `AI Providers` page is a living brain. Providers sit in banks grouped by country, and each one you connect sends a glowing nerve into a `3D` brain that lights up as you wire in more. It looks right in a tiny window or full screen.",
      "`Save image` works in every pane. It always saves the picture from the pane that showed it, so a split window never grabs a file from the wrong project, and it works on images from your agent's tools as well as the ones in replies.",
      "GIFs keep your saved chats light. The chat history keeps a still first frame, and when you reopen the chat the real GIF plays again as long as the file is still on your computer, so each saved GIF takes several times less room.",
      "`Qwen Cloud` has its own card in the China bank of the new providers brain.",
    ],
  },
  {
    id: "local-2026-11-05-upstream-01021-local-models-and-attachments",
    label: "Upstream 0.102.1, with grown-up local models",
    date: "2026-11-05",
    items: [
      "Local models just grew up. The tile is now `Local models`, and LM Studio, llama.cpp, vLLM or any OpenAI-compatible gateway is one `Add endpoint` away, with or without a key. GG learns the real context size each model runs with, and you can pin a `Context length` yourself, so long chats stop getting cut short. Your saved local model comes back after a restart, and the picker groups models by server.",
      "Attachments arrive the way you sent them. Big files go through instead of failing quietly, GG reads PDF and EPUB files as text, and the files you attached show up by name in your sent message. If a message is over the size limit, GG tells you before sending and keeps your draft and attachments in place.",
      "Long sessions got leaner and cheaper. On Claude, web search runs off to the side so whole result pages stop piling into your chat, web pages are read in tidy chunks that can jump straight to a `#section`, and giant command output gets trimmed at `30 KB`.",
      "OpenRouter got more flexible. Point your key at any compatible gateway with an optional base URL, then press `Sync models` to list exactly what that endpoint serves, with real context sizes and image support.",
      "MiniMax and Xiaomi keys just work. `MiniMax M3.1 Flash` is the new MiniMax default and your key finds its own region, and Xiaomi `Token Plan` keys from Europe and China connect instead of being rejected. `GG Goals` also starts when you tell it to, even on small local models, and one bad setting can no longer wipe the rest of your preferences.",
      "Radio knows when to stop. If the app crashed or was force-quit, the next launch silences the leftover player, and on Windows pressing stop really stops the music.",
      "Code search reads only what it needs. `steroids` now shows a long file's outline first, reads just the functions you ask for, and skips helpers it already showed, so the same answer takes a small fraction of the space. It needs steroids `0.8.1` or newer; if yours is older, your agent says so and tells you to run `steroids upgrade`. Repos that haven't been checked in over a week still say `STALE`, so you can tell when code may be behind.",
      "GG Coder is now free software under the GNU AGPL-3.0. The `Source code` link on the About page opens this Local Fork's own code, not the original project's.",
    ],
  },
  {
    id: "local-2026-11-03-upstream-01001-chat-terminal",
    label: "Upstream 0.100.1, with a terminal in the chat",
    date: "2026-11-03",
    items: [
      "There's a terminal right inside the chat. Start your message with `!`, like `!git status`, and it runs in your project with live output, a `Stop` button and the exit code, while errors show up in their own colour. A picker lists the commands you've run and the ones that fit your project, GG sees the output with your next message, and nothing runs without your OK unless you pick `Always allow in this project`. API keys in your environment never show in the output; they read `[REDACTED]` instead.",
      "Images in replies actually show up now. When GG points at a screenshot or picture on your computer, you see the real image right in the chat instead of a broken icon, and one click opens it full size.",
      "Commands work in every pane. Each `!` command runs in that pane's own project and its output stays in that pane, so a split window never mixes up two projects. Images with Windows paths like `E:/shots/home.png` show up too, and open from the pane that showed them.",
      "The chat holds still. When the message box, the tool feed or your queued messages change size, the conversation now glides into its new spot instead of jumping a frame later.",
    ],
  },
  {
    id: "local-2026-11-01-upstream-0991-snappier-sessions",
    label: "Upstream 0.99.1, with snappier long sessions",
    date: "2026-11-01",
    items: [
      "Long sessions feel a lot snappier. GG now tidies a conversation up at `400k` tokens instead of letting it balloon toward a million, and pulling in a new tool mid-chat no longer throws away the prompt cache, so replies start sooner and cost less. When a giant chat gets summarized, it shrinks and retries instead of falling back to a thin file list, so your agent still knows your goal and what it already did.",
      "Everyday tools are quicker and tidier. `find` runs up to `49x` faster in big repos, helpers start sooner and report back once, with the answer on top, and old checkpoints, diagnostics and helper leftovers clear out after `30 days`. Your prompts never get written into debug logs.",
      "Picking up an old chat just works again. If GG had searched the web earlier in a conversation, reopening it could bounce back with an `HTTP 400` error; now every saved chat continues where you left off. Signing in with your Claude account is sturdier too: GG always presents itself as a current Claude Code, even on a first launch with no internet, so `Opus 5.5` never gets turned away.",
      "Ken's activity bar now matches the main one, with the same `Stop` key and the tool panel toggle right beside it. Home's mode plates and tagline grow together in big windows and stay on one tidy row in small ones, and `Notes` in the side panel wrap instead of running off the edge. On a fresh install, Settings marks the suggested folder `Not saved yet.`, so one press of `Save folder` gets Code, Chat and Motion going.",
      "Your own limits still win. If you set when conversations get tidied up, GG honours that number everywhere, and if you signed in with ChatGPT, the larger context you picked is kept instead of being cut back to `400k`.",
      "`Find ideas` now searches big projects area by area and reads your Git history too. Step 2 shows each area as it goes, early finds appear in Review marked `Still checking` while the rest finish, `Stop search` halts everything at once, and an area that failed offers `Try this area again` without redoing the others.",
      "When GitHub refuses to start your CI, usually because of a billing or spending limit, the CI badge in the title bar now says the checks haven't run instead of looking like an ordinary failure. Your agent is told once, so it stops waiting on checks that never ran.",
      "Your agent is gentler on your PC and clearer with you. Whole-project tests and builds from different windows take turns instead of all running at once, a long check moved to the background is never stopped just for going quiet, and after each command your agent sees exactly which files changed. A project's own check plan runs only the commands you've approved. Replies use plainer words, and your agent stops to ask only when it truly needs your call.",
      "`Notes` tasks are quicker to sort. Every open task now has its own up and down arrows, so one click reorders it without opening the row menu. The `New task` field grows as you type, turns pasted line breaks into spaces, and `Enter` adds the task right away.",
      "Typing a full slash command and pressing `Enter` now sends it, instead of only filling in the name and making you press `Enter` again. If the capitals are off, like `/Commit`, GG fixes the name first. Claude also no longer stops a turn with an error when a failed tool sent back an image or brought in a new tool.",
      "Smaller fixes add up. Panes are ready sooner because they no longer wait for the slash-command list, big `Notes` no longer show stale content, and when a Roadmap Git check fails you get the real reason, like Git taking too long on a busy disk, with what to do next. A custom `/steroids` command of your own now replaces the built-in one, just like a custom `/commit`.",
      "Research tables are easier to scan. Licences are coloured by how freely you can reuse the code, a country tag after a repo shows the country's name on hover, and number and date columns still sort correctly when some rows hold a placeholder like `n/a`.",
    ],
  },
  {
    id: "local-2026-10-29-upstream-0975-gg-world",
    label: "Upstream 0.97.5, with GG World",
    date: "2026-10-29",
    items: [
      "Say hello to `GG World`, the 3D hangout that replaces GG Royale. Open it with the `World` button on Home or the `World` key on the deck: walk around with other players, chat, grab a drink, and sit at an in-game PC that opens your own Supah Coder. `Back` always brings you home. An optional online save keeps your progress, wardrobe and level, and it only switches on after you say yes.",
      "Big, ambitious tasks no longer get stuck on `retrying`. When Claude takes a long, silent think before a big answer, GG now lets it finish, for up to `30 minutes`, instead of cutting it off and starting over, so you get the result instead of a spinner.",
      "Your agent travels lighter. It keeps code comments to one short line, only where the why isn't obvious, and everyday work now loads just the skills that measurably changed results: `durable` for anything that could lose data and `compliance-guard` for privacy and tracking. The rest, two code-search tools that went unused, and the old `/setup-skills` workflow are gone, so runs spend fewer steps on detours.",
    ],
  },
  {
    id: "local-2026-10-25-upstream-0963-pixel-wake-bubble",
    label: "Upstream 0.96.3, with a pixel-art greeting",
    date: "2026-10-25",
    items: [
      "The critter that greets you in a fresh session now talks in chunky pixel art. Its speech bubble uses the same `m5x7` lettering and stepped tail as the `GG Royale` critters, and the critter stands at its true size with a shadow underneath instead of looking squished. Your Local Fork's starting tip and starter buttons still sit just below it.",
      "Your built-in malware guard stays current on `Windows`. A quick refresh of the daily threat feed could leave GG holding the previous day's list, so a newly flagged package might slip through. GG now notices every refresh, so fresh warnings apply right away.",
    ],
  },
  {
    id: "local-2026-10-25-upstream-0962-one-move-edits",
    label: "Upstream 0.96.2, with changes made in one move",
    date: "2026-10-25",
    items: [
      "Your agent now makes each change in one move. It writes only the lines that are new and runs your tests in the same step, instead of editing, checking and re-running one by one. It also starts every session already knowing your project's files, so its first move can open the right ones instead of looking around. Upstream measured a typical task finishing about `21%` faster while using less of your plan.",
      "On Windows, those one-move edits don't trip over `python3`. On many PCs that name only opens the Microsoft Store, so the edit would fail and your agent would lose a turn retrying. When GG sees that, it tells your agent to use the `python` you actually have installed. If `python3` works on your PC, nothing changes.",
    ],
  },
  {
    id: "local-2026-10-24-upstream-0961-royale-and-pixel-home",
    label: "Upstream 0.96.1, with GG Royale and a pixel-art Home",
    date: "2026-10-24",
    items: [
      "Home got the new pixel-art look, with your name on it. The hand-lettered gold title spells `Supah Coder` on Home and at the top of `What's new`, and the little coloured dots beside `What's new` still tell you whether the Local Fork or upstream has notes you haven't read.",
      "`What's new` keeps its `Local Fork`, `Upstream` and `Decisions` tabs, now sitting on the new notes board in the same pixel lettering. In a narrow window the tabs shrink to fit on one line instead of wrapping.",
      "`GG Royale` opens from any pane. Press `Royale` on Home, or the `Royale` key in a workspace's usage panel, and the game fills the window. `Back` takes you straight back to where you were, and your session keeps running underneath.",
      "`Opportunities` is easier to find your way around. A fixed header shows a one-line status and `Find ideas`, and three tabs sort the rest: `Ideas` for suggestions, `Checks` for setup and saved check results, and `Past ideas` for history. The panel opens on whichever tab has something for you and stays where you put it. Each idea is a card that opens in place, so the others stay in view, and the wording is plainer throughout.",
      "When `Opportunities` spots a group of similar items, you can build one example and let GG generate the rest, one approved step at a time. GG creates the generator, checks that it rebuilds your example exactly, then previews every other item: which files would be created, changed, left alone or in conflict. Nothing is written until you approve that exact preview, each item gets its own undo, and files GG didn't create are never overwritten.",
      "Question cards keep their layout. When your agent adds details such as a file-by-file plan, the line breaks and indentation come through as written, and a long one scrolls inside its own box, keyboard included, instead of pushing the answer options out of reach.",
      "Idea searches finish cleanly. A search now ends as soon as its result is accepted, rather than sending one more request that current Claude models turn away, which could end a finished search with an error.",
      "Meet `GG Royale`, an online blackjack table played with chips you earn by coding: finished runs, commits, squashed bugs and deploys all pay out, and you can sit at a table and chat with other players. There's no real money anywhere. Nothing is sent until you open it and agree to link, and even then it only hears that something happened, never your code, files or prompts. You can delete all your Royale data any time.",
      "Home is now an evening clearing in the pines that follows your local time of day, with fireflies, chunky plate buttons and pixel tooltips. The `What's new` window opens beside a little campfire to match.",
      "Fewer long stalls when the AI goes quiet. If a reply on a warmed-up conversation hasn't started in about `30 seconds`, GG quietly sends one backup request and keeps whichever answers first, so a stuck request no longer costs you minutes of `Retrying…`. A slow but healthy reply is never cut off.",
      "Your agent reads routine command output in fewer tokens. Folder listings and long `git log` or `git status` output are trimmed to the facts, while failures and error messages always come through in full.",
      "`Gemini` is gone from the login list, the model picker and startup, because Google is suspending accounts that use its Gemini subscription through third-party tools. That includes the `Gemini API key` option added earlier. If you were signed in, GG simply moves you to another provider.",
      "Grok subscription chats now introduce themselves as the latest `Grok CLI` version, after xAI started turning older clients away with an `HTTP 426` error.",
      "The built-in skills for security, privacy law, databases, UI design, speed and debugging are leaner and more up to date, so they kick in at the right moments with less wasted effort.",
    ],
  },
  {
    id: "local-2026-10-21-upstream-0950-trophies-and-steady-logins",
    label: "Upstream 0.95.0, with trophies in every pane",
    date: "2026-10-21",
    items: [
      "Trophies know which pane earned them. With panes side by side, the unlock card rises just above the message box of the pane where you did the thing, so it never covers what you're typing, then flies into that pane's own trophy key. Every pane still keeps its trophy count up to date, so the number you see is always right.",
      "Roadmap proposals stay fresh. When your agent drafts a Roadmap change and then improves it, the new version replaces its own pending proposal right where you're reviewing it, so you no longer have to hit `Reject draft` just to let it try again. A proposal from another chat is never overwritten, and once you approve one it stays put.",
      "Trophies are here, and there are `144` of them to hunt. Every one you earn teaches you something GG can do, from your first slash command and a polished `Enhance` prompt all the way up to a `365`-day streak. Each unlock rises into view as a card that charges up, crackles with light and spins over, with its own sound, then files itself away.",
      "Open the context key on the deck and hit the trophy button beside your level to see what you've won, what's still out there and exactly how to get it. Everyone starts from zero today.",
      "No more surprise sign-outs. When several windows refreshed your login at the same moment, one could wipe out the fresh login another had just saved, and every chat suddenly said `Not logged in`. Now GG notices the newer login and keeps using it, so your sessions stay connected through the night.",
      "GG keeps its flight recorder running no matter how long the app stays open. It used to go quiet after just `15 minutes` when the log file was nearly full, so when something went wrong a day later there was nothing to look at. Now it rolls over to a fresh file and keeps recording.",
    ],
  },
  {
    id: "local-2026-10-19-upstream-0942-safe-installs-and-guarded-tools",
    label: "Upstream 0.94.2, with installs your agent can't be tricked into",
    date: "2026-10-19",
    items: [
      "Safety blocks show up in the pane where they happened. When GG stops a risky install or a booby-trapped instruction, that pane's chat gets one plain line saying what was stopped, and repeats fold into a single row instead of piling up. Reopening the session brings the same rows back, so you can always see what got blocked and why.",
      "Your `MCP` list now tells you when a server's tool was hidden for looking dangerous. You'll see a short note under that server, right next to the sign-in and connection messages you already get.",
      "Your agent can no longer install a hijacked package. GG skips any release younger than `2 days`, checks every install against a public malware list that refreshes itself daily, and quietly moves ancient versions with known serious holes, like `axios@0.21.1`, to the fixed release in the same line. If something already in your project gets flagged later, GG spots it and makes sure future sessions steer clear.",
      "Poisoned skills, sneaky `MCP` servers and booby-trapped web pages can't turn your agent against you. Skills carrying malware never load, MCP tools with hidden orders stay hidden, and a README that tries to make your agent leak your keys or switch off its own safety gets stopped cold.",
      "Work whose tests passed now shows as verified. Your agent often runs tests inside a bigger command, which GG couldn't count as proof, so finished work could still look `incomplete`. Now GG quietly re-runs just those tests on their own, and the badge tells you the truth.",
      "GG got leaner. Web search only loads when you actually ask about the web, searches hand back less clutter, and one unlucky search over minified files can no longer flood your chat, since oversized output is held to its `50 KB` cap. After your agent changes code, you get a short summary instead of a long report.",
      "Research-heavy sessions keep flowing. A web search and page fetch right before your chat got tidied up could make every later message bounce back with a `400` error. That's fixed at the root, and a session already stuck that way recovers on your next message.",
      "The titlebar stops calling your project `not a git repo` just because git was slow to answer on a busy machine. GG waits it out in the background and shows the real state.",
    ],
  },
  {
    id: "local-2026-10-17-upstream-0934-renames-and-no-surprise-bills",
    label: "Upstream 0.93.4, with renamable sessions and no surprise bills",
    date: "2026-10-17",
    items: [
      "Give any session a name you'll recognise at a glance. Click `Rename` next to a session in your project's list, type the new name and save it.",
      "When your agent suggests changes to a Roadmap phase, you now see exactly what would change before anything is saved. Each changed field shows `Before` and `After`, and nothing happens until you pick `Apply edit` or `Reject edit`. If the phase changed in the meantime, you'll see `This edit is out of date.` instead of overwriting newer work.",
      "A task that stops short now tells you why. `Tasks` explains whether Autopilot handed the work back to you, the run ended without the task being marked done, or GG Coder closed mid-run. A task that's waiting on you reads `needs review` instead of a plain blocked.",
      "When you're driving a session yourself, your agent now waits for your answer to its question for as long as you need, and the card no longer claims it stopped waiting.",
      "Long jobs no longer die at the `5 minute` mark. A hidden limit was cutting off big file writes and long, quiet thinking on every model, then retrying the same doomed request until it gave up. If a huge write still stalls, your agent is asked to break it into smaller pieces, and the error now says the reply stalled instead of blaming your internet.",
      "No surprise bills. `MiMo UltraSpeed` and `Claude Opus 5.5 Fast` ask before you switch to them, and paid models never sneak into Ken, helpers, restarts or your saved default.",
      "Your agent reacts the moment a build, test run or CI check fails, usually within about `2 seconds`, instead of waiting for the whole job or a timer. If something breaks after it has already finished its turn, it comes back to deal with it on its own.",
      "Answering your agent's questions feels smoother. Your pick fills in and holds for a beat before the card melts away, and number keys like `1` press just like a click. Cards with several questions have one `Send answers` button at the very bottom, and you can still send early: it shows how many you've answered and sends the rest as skipped.",
      "Million-token models keep far more of your conversation in view. `MiMo`, `DeepSeek` and `Kimi` now tidy up near `850K` tokens instead of a third of the way in, while Grok and Gemini 3.1 Pro tidy up just before their pricier long-context rates. `GPT-6 Astra` on `Experimental` still keeps its full larger window.",
      "Gemini works again for personal Google accounts. Pick `Gemini API key` next to `Sign in with Google` and paste a key from Google AI Studio. It's used first whenever it's set, and disconnecting it leaves your Google sign-in alone.",
      "Image generation works again with your ChatGPT login, on the same image service Codex uses. It can make `transparent backgrounds`, blend up to `5` reference images in one edit, tells you the size you actually got, and says plainly when your plan or daily limit is the problem. Every image that finishes is still saved if a later one fails.",
      "Grok got a lot sharper in long sessions. It now runs on xAI's newer `Responses API`, so it keeps its own reasoning from one step to the next instead of starting cold after every tool call, and xAI still remembers your conversation so long chats stay cheaper and snappier. Both API keys and `SuperGrok` logins get it.",
      "`Claude Fable 5.1` gets its full `xhigh` thinking when you ask for it.",
    ],
  },
  {
    id: "local-2026-10-15-enhancer-highlights-and-mcp-retry",
    label: "Enhanced prompts keep their highlights, and stuck tools come back",
    date: "2026-10-15",
    items: [
      "Tweak a prompt after `Enhance?` without losing its help. The terms it corrected stay highlighted while you edit the rest of your message, and hovering one still shows what you originally typed. Only a term you change yourself drops its highlight, since the explanation no longer fits. The highlights carry over into your sent message too.",
      "A tool server that failed to start gets another try every time you start fresh with `New`. If it connects this time, its tools are ready in your new chat without restarting the app. Servers waiting for you to sign in are left alone until you do.",
    ],
  },
  {
    id: "local-2026-10-15-upstream-0920-fast-models",
    label: "Upstream 0.92.0, and Fast is now a model you pick",
    date: "2026-10-15",
    items: [
      "Fast mode is here, on the plans you already pay for. Pick `GPT-6.1 Sol Fast`, `GPT-6 Astra Fast` or `GPT-6 Luna Fast` and Codex answers from its priority lane using your ChatGPT plan: same brains, less waiting, though your plan's limits go faster.",
      "`Claude Opus 5.5 Fast` is in the model menu too, streaming answers up to `2.5x` faster with your Claude login. Anthropic bills it to your usage credits, so if they're off you'll be told exactly where to switch them on instead of seeing a confusing limit error.",
      "The old `Fast on · 2.5× credits` switch under `More` is gone, because `GPT-6 Astra Fast` does exactly the same thing and now sits with the rest of your models. Chats where you'd switched it on reopen on `GPT-6 Astra Fast` by themselves, keeping the `Stable` or `Experimental` context you picked. Pick `GPT-6 Astra` again any time to go back to normal speed.",
      "Zoom in or out with `Ctrl +` and `Ctrl -` all you like. Your chat now stays right where it belongs, with the newest message sitting neatly above the message box instead of sliding underneath it. Resizing the window or a split pane keeps your chat on its newest line too.",
      "`esc` closes the panel under your message box, wherever you clicked. Your agent keeps right on working while you do it, and one more `esc` stops it whenever you want. With panes side by side, it closes only the panel in the pane you're working in, so the others stay just as you left them. `Usage` and `Model` now get the same tidy header and close button as everything else.",
      "`Goal settings` now uses the whole panel. No more odd empty strip down the side, and the context box hugs what you've added instead of sitting there as a big empty slab.",
    ],
  },
  {
    id: "local-2026-10-14-reviews-above-the-deck",
    label: "Reviews above the Deck, and session lists that keep up",
    date: "2026-10-14",
    items: [
      "Plan approvals and Roadmap drafts are back where you can see them. When the `Deck` arrived, a review waiting for you could slip underneath it, leaving your message box locked with nothing to click. `Plan approval required` and `Roadmap draft` now sit right above the `Deck`, so `Approve`, `Feedback` and `Create phase` are always in reach, and an open review takes half the window so your conversation stays in view. Update progress and `Retry Roadmap review` stay on top too.",
      "Your newest sessions show up again when you go back to a project. Coming back from a session could ask for the list before the app was ready, and when that failed it quietly kept showing an older copy without anything you'd done since. It now waits until it's ready and tries again if a refresh fails. If it still can't refresh, you'll see `Couldn't refresh this list, so it may be out of date` with `Retry`, instead of an old list passed off as current.",
      "Projects and sessions load faster, too. The app now remembers what each saved session contains and only re-reads the ones that changed, so going back to the same list is close to instant instead of taking a second or more.",
    ],
  },
  {
    id: "local-2026-10-14-upstream-0911-deck-and-pinned-actions",
    label: "Upstream 0.91.1, with the Deck and your favorite buttons up top",
    date: "2026-10-14",
    items: [
      "Meet the `Deck`, the new home for everything at the bottom of your window. Your model, usage, background tasks, checklist and radio now open right where you type instead of floating over your chat, so your conversation gets a lot more room to breathe.",
      "`New`, `Notes` and `Tasks` stay pinned at the top of every window, one click each, so you never dig through a menu to start fresh or check your list. `Tasks` shows how many are waiting, and on a narrow window the buttons shrink to icons instead of disappearing.",
      "Light mode keeps its liquid glass. The new title bar keys, the `Deck` and its panels all wear the same frosted look as the rest of the app, while Dark gets upstream's sleek new style. One `Appearance` setting switches every window at once.",
      "Your project's Git story is one tap away. The `Git` panel shows every changed file with its line counts, plus your open pull requests and issues on GitHub.",
      "Picking a model is quicker. Type something like `opus55` and the right one pops up, and you can jump straight to any thinking level instead of clicking through them one by one.",
      "Tables and code blocks now stretch across the whole chat, so columns stop squishing while your reading text stays a comfy width. Settings also gets an `About` tab and opens fully loaded, without a half-ready flicker.",
      "Attach a repo to a goal, or add a folder with `/add-dir`, and its own slash commands come right along in the `/` menu, running exactly like your project's own.",
      "A goal that's already running in another window or on your phone is never started a second time, so you won't end up with two Kens working the same goal.",
      "The `Goals` farm now makes cozy little sounds when you poke things, timed right to each animation.",
      "Your Local Fork still never checks for or downloads updates on its own, so upstream's new update key stays switched off here.",
    ],
  },
  {
    id: "local-2026-10-13-upstream-0880-ken-status-and-medium-claude",
    label: "Upstream 0.88.0, with Ken's status pill and smarter Goals workers",
    date: "2026-10-13",
    items: [
      "You'll never wonder whether `Goals` is still working again. A little storybook pill in the corner of the farm now tells you exactly what Ken is doing, like `Reading search.ts`, with a live timer so even a long think clearly reads as progress. Hover it for one more detail. Ken also pops a thought bubble over his head while he thinks, waits on a command or needs you, and the pill politely steps aside while he's talking or a question card is up, so the farm never gets cluttered.",
      "The `Steroids` page now shows how much disk your code library takes, like `2.0 GB on disk`, right next to your repos and files, and the row lines up cleanly with everything around it.",
      "The power switch in Settings now simply reads `Keep awake`. Your project folder still saves only when you choose `Save folder`, so a half-typed path never replaces the folder you're using.",
      "Claude `Opus 5.5`, `Sonnet 5.5` and `Haiku 5.5` now start fresh chats at `medium` effort, the same default Anthropic uses, so answers come faster and cost less. Any level you've already picked stays exactly as you set it.",
      "`Goals` workers now build from real code instead of memory. With `Steroids` installed, builders and checkers can look up how real open-source projects actually use a library before they write a line, so the work lands right the first time.",
      "Searching your project is faster and more complete. Big searches now share the work across your computer's cores, skip folders your project ignores like build output and caches, and look through up to 100,000 files instead of quietly stopping at 10,000, so even huge projects get every match.",
    ],
  },
  {
    id: "local-2026-10-12-upstream-0872-goals-and-safer-settings",
    label: "Upstream 0.87.2, with Goals in beta and safer settings",
    date: "2026-10-12",
    items: [
      "Say hello to `Goals`, now in beta. Tap `Goals` on the home screen, then `New goal`, name it, describe the outcome you want and attach any folders it should know about. GG Goals agrees the plan with you up front, then does the work itself or sends a little team of critter workers off to build, scout and check while you watch them on a cozy farm. Every stretch of work ends with an end-of-level card showing the time, workers, turns and tokens it took, plus one tap to `Read summary in Chat`.",
      "Goals open where you picked them. In a split window, choosing a goal opens it in the pane that showed the picker instead of taking over your first pane, and a goal window stays a goal, name and all, after it reconnects.",
      "Goal workers see every folder you attach, even ones you add after the goal has started. A worker picking up a `followup_task` can now edit those files properly instead of working around them.",
      "Changing your projects folder in Settings no longer wipes everything else. Your saved models, `Autopilot` picks, hidden projects and local endpoints all stay exactly where you left them, and two windows saving at the same moment can no longer leave your settings file broken.",
      "A run that fails now plays the error cue instead of the happy done sound, so you can tell what happened without looking.",
      "Questions wait for you. A question the agent asks still shows up after you reload the window, and stopping a run leaves it open for you to answer.",
      "Your Local Fork still never checks for or downloads updates on its own, so upstream's new update parade stays switched off here.",
      "Long sessions stay cheaper. Adding or removing a folder mid-chat no longer re-sends the whole conversation, and when a worker finishes or a background task wraps up, the agent keeps its train of thought and your cache instead of starting over. It also waits until your context is half full before tidying up old tool output, so cleanups stop costing more than they save.",
      "Rewriting files is smoother. When the agent needs to replace a file it just does it instead of stalling, and it backs up any lines it hadn't looked at yet so nothing you care about quietly disappears.",
      "Switch languages mid-chat and the agent keeps up. The moment a new language shows up in your project, it picks up the right coding style, and its helper agents get the same guidance, all without throwing away the conversation's cache.",
    ],
  },
  {
    id: "local-2026-10-09-upstream-0860-commit-leaner-claude-and-project-health",
    label: "Upstream 0.86.0, with /commit, leaner Claude runs and Project Health",
    date: "2026-10-09",
    items: [
      "Meet `Project Health`, a score from `0` to `100` in your workspace header. It checks your project for oversized files, messy hygiene, missing safety nets and leaked secrets, lists the worst offenders, and `Review` hands any of them to the agent to sort out.",
      "Split panes stop doubling up on background work. Panes on the same project now share `one` set of git and GitHub checks instead of each running their own, so three panes on one repo do a third of the polling they used to.",
      "What's New moved into the new campfire scene, where pixel critters gather round the fire and each update is a story in its light. The `Local Fork` and `Decisions` tabs live right inside it, next to upstream's own notes.",
      "Popovers got a glow-up. `Background tasks` and `Schedules` open in a glassy panel with tiny critters showing what each job is up to, and each task now has a `Stop` button. The model picker closes with the same smooth motion and still opens clear of a narrow footer.",
      "Links in chat open straight in your default app, `mailto:` and `tel:` included. If a link can't open, you get a notice saying so instead of a click that does nothing.",
      "Ask the new `Don't embarrass me` checklist to look at your project the way a seasoned developer would on day one, and any result your code has moved past is marked `Code changed since` so you never trust a stale verdict.",
      "Meet the built-in `/commit`, in every project. One command runs your checks and tests, has a reviewer look over the change, then commits it, and pushes when your branch already tracks a remote. Because the commit is now where work gets proven, plain replies stop showing an `Unverified` badge just because no checks ran yet.",
      "Autopilot asks for proof before Ken reviews. If a run changed code without checking it, the agent runs its checks once first. Work that still isn't proven after that comes back to you with the reason, so Ken never signs off on untested changes.",
      "Checks count even with harmless commands around them. A test run next to something like `cat` or `git diff --stat` now counts as a real check, while anything that could hide a failure or write files still doesn't.",
      "Claude runs reuse more and break fewer edits. Every copy of a project now shares one cached set of instructions, busy tool loops use a short-lived cache while your own messages hold the long one, and Claude gets a simpler edit tool about a `quarter` the size of the old one.",
      "Fewer runs die on a bad network day. When a provider hiccups with a Cloudflare `520` to `524` error, the agent now retries instead of stopping your task cold.",
      "Every request travels far lighter. The agent now uses upstream's trimmed instructions and small starter toolset, keeps only the Local Fork rules that add something upstream lacks, and loads rarely used tools the moment it reaches for them. Each request sends about `21,000` fewer characters.",
      "Meet `Claude Haiku 5.5`. It replaces Haiku 4.5 with a `1M` token memory and room for `128K` tokens of output, and `Kimi K2.7 Code HighSpeed` joins Moonshot.",
      "You can watch Claude think again. Newer Claude models show their reasoning as readable summaries, and `Codex` thoughts arrive in tidy separate sections instead of one long wall of text.",
      "A restarted shell picks up where it left off. If the agent's shell has to restart after a stall, it comes back in the same folder with the same environment instead of starting from scratch.",
    ],
  },
  {
    id: "local-2026-10-06-upstream-0822-clearer-failures-and-leaner-agent",
    label: "Upstream 0.82.2, with clearer failures and a leaner agent",
    date: "2026-10-06",
    items: [
      "No more staring at a dead end when the agent won't start. A pane that can't reach the agent now says `Couldn't connect to the agent.`, shows what went wrong, and gives you a `Try again` button right there.",
      "The model pickers tell the truth. If the model list fails to load, both pickers say so and suggest reopening the project, instead of claiming they're still connecting.",
      "Stopping a background task reports back. If `kill` doesn't work, you get a notice saying why, instead of a button that quietly does nothing.",
      "Every request travels lighter. `Code search` and helper agents now load only when a task needs them, so everyday requests stop carrying their full setup. They come up in only a small share of sessions, so most work starts lighter.",
      "When you name the checks you want, the agent runs `only those`.",
    ],
  },
  {
    id: "local-2026-10-05-upstream-0821-checklist-and-clearer-errors",
    label: "Upstream 0.82.1, with a project Checklist and clearer error notices",
    date: "2026-10-05",
    items: [
      "Every project gets a health hub. Open `Checklist` from the top of a chat pane to work through setup, tests, security and shipping one check at a time. Results are saved, each pane checks its own project, and you get a nudge when a check is due again.",
      "When a chat hits a snag, the notice tells you what to do next. Usage limits, sign-in trouble and unavailable models each get their own notice with expandable details and a `Choose model` or `Switch provider` button when switching helps. Rate limits show the time the provider says you can retry, and a rotating crew of critters keeps you company.",
      "Attachments land every time. `Send` waits until your files finish loading, so nothing gets left behind, and a file that fails to load tells you instead of quietly vanishing.",
      "Fresh starts feel fresh. A new session opens straight to the welcome screen instead of showing the last run's `cancelled` status.",
      "Your plans wait for you. When the agent hands over a plan for review, it stops cleanly instead of burning extra turns while you decide.",
      "`Ultra` on OpenAI thinks the way Codex does, and helper agents now inherit the effort level you picked instead of quietly dropping to the lowest one.",
      "`Checks passed` means what it says. Mixed shell commands no longer count as fresh verification, and the agent has a clear way to run its checks and look over its changes without hiding a failure.",
      "Every turn is a little lighter. The agent loads its task list tool only when it needs it and follows shorter house rules, so each request sends about `1,400` fewer characters.",
      "`Find references` reaches further in JavaScript projects without a config file. It includes callers in files you haven't opened and tells the agent when coverage is incomplete.",
    ],
  },
  {
    id: "local-2026-10-04-upstream-0810-faster-openai-and-multi-file-edits",
    label: "Upstream 0.81.0, with faster OpenAI runs and multi-file edits",
    date: "2026-10-04",
    items: [
      "Your `ChatGPT` and OpenAI API key chats move faster. The agent can now send several tool calls in one go instead of one per reply, and it stops spelling out every blank option on each call, so work lands sooner and costs fewer tokens. Prefer the old one-at-a-time style? Set `codexResponsesLite` and `codexStrictTools` to `on` in your settings file.",
      "Changes that span files land in one step. The agent can edit several files in a single call instead of crawling through them one turn at a time, so renames and refactors across your project finish sooner. If one file fails, the rest still save and the agent retries only the one that failed.",
      "Bug fixes stick. When the cause is clear, the agent sends the fix together with a small test that catches the bug and runs your tests once, so the same problem can't quietly come back.",
      "Less busywork before the real work. The agent no longer hunts for instruction files it has already read, and it skips loading specialist skills for everyday fixes and renames.",
      "`Gemini` works with your whole toolbox again. A hidden snag made it refuse requests whenever certain tools were loaded, like `web_fetch`; that's fixed.",
      "Helper agents start reliably in the desktop app again. A crash that stopped the `subagent` tool before it even began is fixed, so handing off work just works.",
    ],
  },
  {
    id: "local-2026-10-04-upstream-0790-campfire-and-faster-agent",
    label: "Upstream 0.79.0, with a campfire Home and a faster agent",
    date: "2026-10-04",
    items: [
      "Your Home screen is now a cozy campfire clearing in the pines, and it follows your clock. Stars and an owl at night, mist and waking birds at dawn, sunbeams by day, then fireflies and bats at dusk.",
      "Replies look finished from the very first letter. Bold, code and links render as they stream instead of flashing raw symbols, and a floating pill takes you back down to `You have new chats` or `You have a new question` when you scroll away.",
      "Plan review opens full window, laid out just like your chat, with a little critter crew keeping you company while you accept, reject or send feedback.",
      "Your laptop won't nap halfway through a big job. The new `Keep computer awake` switch in Settings, under `Power`, keeps it working while the agent runs; your screen can still turn off.",
      "No more paying full price by surprise. If you step away long enough for the AI's memory of your chat to go cold, a heads-up appears before you send, with a one-click `Compact first` to keep the next message cheap.",
      "Motion mode learned sound and style: sound effects that stay locked to the action when you retime it, real motion blur, music that cuts on the beat, and `10` fresh animation pieces. `GG Motion` checks also run up to `4` parts at once.",
      "Your agent answers sooner and spends fewer tokens. The extra self-review pass that padded every turn is gone; `Autopilot` reviews and your project's checks still run as before.",
      "Helper agents have to meet the bar. The main agent can set checks up front, like a file must exist or a command must pass, and each one is judged from what the helper really did: `PASS`, `FAIL` or `UNVERIFIED`. Every helper report also lists the files it really read and changed.",
      "The agent can now debug like a pro. The new `debug` tool pauses a Node program on a breakpoint, steps through it line by line and reads live variables, so bugs get found by watching the code run.",
      "A question you missed no longer freezes the agent. After `10 minutes`, or `2 minutes` on `Autopilot`, it carries on with its best guess, and if you answer later your answer still gets sent.",
      "Send a new message while a command is running and the agent stops right there to read it, while file edits always finish cleanly so nothing is left half-written.",
      "A sturdier safety net. The agent refuses git commands that would wipe uncommitted work, scripts piped straight from the internet into your shell, and packages with lookalike names. Web pages that try to sneak orders to the agent get flagged.",
      "Give the agent house rules. A short markdown note in your project's rules folder sets its habits, and it gets a reminder whenever its output breaks one, like leaving a stray `console.log`.",
    ],
  },
  {
    id: "local-2026-10-01-upstream-0750-ken-face-and-home-critters",
    label: "Upstream 0.75.0, with Ken's face and a lively Home",
    date: "2026-10-01",
    items: [
      "Ken has a face. His replies now open with a little animated pixel portrait that blinks and talks while he types. Flip `Autopilot` on and he wakes up with a happy hop beside the big `KEN ON` banner; flip it off and he nods off with a sleepy `z`.",
      "Your Home screen is alive. The whole critter crew beams in along the bottom on a fresh world each visit, from a sunny meadow to a beach, a desert, snow or deep space. Watch them wander, meet up and play, and click one to make it jump.",
      "File chips under the message box now slide in when you attach or `@`-mention a file, and fold away smoothly when you remove them or send, instead of popping in and out.",
    ],
  },
  {
    id: "local-2026-10-01-upstream-0740-critters-and-palette",
    label: "Upstream 0.74.0, with helper critters",
    date: "2026-10-01",
    items: [
      "Helper agents now show up as little pixel critters above the chat. They beam in, wander around, hop with each new task and now and then say what they are doing, then wave goodbye when they finish. Click one to see how it reacts.",
      "Chat stays where you scroll. While the agent is still typing, scrolling up to reread something no longer pulls you back to the bottom, and scrolling back down turns following back on.",
      "Signed in with `ChatGPT`? Long replies no longer stop mid-sentence, because the agent picks up where the reply was cut off. `GPT-6.1 Sol` replaces GPT-6 Sol in the model list, and `GPT-6 Astra` stays your default.",
      "A command like `npm run dev &` no longer leaves the agent waiting for two minutes. Helpers that hit their time limit now bring back what they found, and the agent has to read the rest of a big file before it can rewrite the whole thing.",
      "Passwords inside database links, like the ones `Redis` uses, are now hidden from the agent. Invisible text tucked into files like `AGENTS.md` is removed before the agent reads them, and tooltips fade out gently instead of blinking away.",
      "`GG Motion` checks every video for harmful flashing. Your project list leaves out hidden tool folders and projects you never worked in, and on `Windows` the window layout menu no longer opens behind the chat.",
      "Press `Ctrl+K` (`Cmd+K` on Mac) to open a `Commands` palette with your collection commands, grouped into Everyday, Specialist, Setup and Other. Type to search. If a command file could not be read, the palette tells you why instead of quietly leaving it out.",
      "The session pickers now show each session's last reply and model, so you can tell sessions apart at a glance. If a session will not open, the picker explains why in plain words, with `Details` for the full message. In narrow windows, the picker's header actions fold into a `More actions` menu.",
      "A `/command` you send while the agent is busy now reaches it as the command's full instructions, not just its name, and the queue still shows what you typed. If the app cannot take a message right then, it asks you to wait for the current work to finish instead of failing quietly.",
      "Your mentor is called Ken again. Both `@Ken` and `@Supah` still reach him, and his replies show the same name live as they do when you reopen a session.",
      "Pane controls come first when you move around with Tab and keep a visible focus ring. A single pane no longer has a frame drawn around it.",
      "Controls under the message box show a hover label, plus a small arrow where they open a picker. Picker buttons are bigger and easier to hit, the search box shows a clear focus ring, and rows no longer stretch across very wide windows.",
      "The tagline on Home stays readable over the dotted background, and the Home buttons wrap in narrow windows. The radio and window layout buttons have new headphones and grid icons.",
    ],
  },
  {
    id: "local-2026-09-28-readable-tables-and-slash-menu",
    label: "Tables that fit your pane, and a clearer slash menu",
    date: "2026-09-28",
    items: [
      "Wide tables in chat now wrap their text to fit the pane instead of pushing out a sideways scrollbar. A table only scrolls sideways when its columns truly cannot get any narrower.",
      "The `/` menu has a solid background, so command names and their hints stay easy to read over the chat behind it.",
      "`/steroids` folds its list of suggested repos under a `Show table` button, so the question about how many to index stays in view. Open it to compare the ranked picks, and `Hide table` tucks it away again.",
    ],
  },
  {
    id: "local-2026-09-28-upstream-0721-motion-and-sonnet-55",
    label: "Upstream 0.72.1, with Motion videos and Sonnet 5.5",
    date: "2026-09-28",
    items: [
      "Home has a new `Motion` button beside Code and Chat. It opens a workspace for short videos like product launches, feature demos, social ads and explainers, with its own session list and a `+ New video` button. An empty Motion screen offers starters such as `Launch my product` and `Make a social ad`, which fill in the message box so you can add your link or files before sending.",
      "Motion panes now come back when you reopen a saved layout instead of quietly disappearing. Reviewed command runs only start inside Code workspaces, so they cannot fire from Chat or Motion by accident.",
      "`Claude Sonnet 5.5` replaces Sonnet 5 as Anthropic's starting model, and you can push its thinking up to the extra-deep `xhigh` level. If you had Sonnet 5 picked, you move to 5.5 automatically.",
      "Custom commands can now show what to type after them. Highlight a command in the `/` menu and its hint appears on that row, wrapping underneath in narrow panes.",
      "`/sweep --map` splits a whole codebase into areas to check, and `/sweep --merge` gathers the results into fix tasks you run one at a time. `/trace`, `/parity`, `/contract`, `/flow` and `/ship` now share one set of rules, so they stay read-only, avoid filing the same task twice, and ask their questions as clickable cards.",
      "When the code checker for a language is missing, the agent tells you once how to install it instead of going quiet or repeating itself.",
      "The `Radio` is ready as soon as the app opens, so your stations load on the first click.",
      "The message box resizes more smoothly while you type and send.",
    ],
  },
  {
    id: "local-2026-09-28-upstream-0720-settings-and-clearer-questions",
    label: "Upstream 0.72.0, with a Settings screen and clearer questions",
    date: "2026-09-28",
    items: [
      "`Settings` now opens as a full screen instead of a popup, with tabs for `General`, `AI Providers`, `Remote`, `MCP` and `Steroids`. The gear on Home takes you there, and going back refreshes Home so your changes show right away.",
      "Home has a gently moving `dithered wave` behind the Supah Coder banner. It pauses when the window is out of focus, and `Background on` under Settings, Effects turns it off. The app also has a crisper icon set throughout, and the memes button is gone.",
      "New models arrived with the update: `Kimi K2.8 Preview`, `DeepSeek V4.1 Flash` with screenshot support, Sakana's `Fugu Max`, and `Qwen3.8 Max` as OpenRouter's starting model. Your Kimi sign-in also renews in the background, so it no longer expires mid-session.",
      "Every question card now says what the agent found and why it needs your call, so a card makes sense even if you skipped the chat above it. When the agent gets a card wrong and has to redo it, the status reads `Question closed` instead of claiming it is continuing with a decision you never made.",
      "The agent answers your question first. If what you asked is unclear, it answers the likeliest reading and tells you what it assumed, and only asks when it truly cannot go on without you.",
      "When a pane loses its connection, it shows `Reconnecting…` again instead of looking frozen.",
      "Simple housekeeping like `git status` no longer makes the agent ask to re-check work that has not changed.",
      "Folded code previews keep their green and red diff colours, the message box switches to a shorter hint when the full one would be cut off, and letters like g and y are no longer clipped in the plan review header.",
    ],
  },
  {
    id: "local-2026-09-27-upstream-0705-steadier-replies",
    label: "Upstream 0.70.5, with steadier question cards and big edits",
    date: "2026-09-27",
    items: [
      "No more blank window when the agent asks a few quick questions at once. A card with two or more `Yes / No` questions could empty the whole window. The cause is fixed, and your sessions stay right where you left them.",
      "Large file edits are no longer cut off partway through. While the agent is writing a big change, it can pause for up to five minutes between chunks before the run is treated as stuck. Before this fix, the limit was 90 seconds.",
      "Models that think quietly for a long time get more room. The agent now waits up to ten minutes of silence after thinking starts, and up to fifteen minutes in total, so a hard problem is not stopped just before the answer arrives.",
    ],
  },
  {
    id: "local-2026-09-26-steadier-commands-and-questions",
    label: "Long commands that keep going, and questions you can always finish",
    date: "2026-09-26",
    items: [
      "A slow build or install is no longer cut off because the agent guessed it would be quick. After two minutes it moves to the `Background tasks` list and keeps running while the agent carries on. A command that prints nothing for ten minutes, or runs past an hour, is stopped as stuck, so a hung step cannot hold your session forever.",
      "Closing the app on Windows now also closes the commands the agent started, so no stray builds or servers are left running in the background after you quit.",
      "A card with several questions always has a `Send answers` button that shows how many you have answered. Questions you leave open reach the agent as skipped, and choices you ticked are included, so an optional question never leaves `Stop` as the only way out.",
      "If a question was no longer waiting when you answered, the card closes and says `That question expired before your answer arrived.` instead of staying clickable. When you stop a run while a question is open, the agent is told you did not answer rather than being left to guess.",
      "`Enhance?` now focuses on vocabulary. It swaps everyday descriptions for the term a seasoned practitioner would use, in any field from code and design to video, audio, or writing, and highlights each new term next to your own words so you can learn it. Your request, details, and limits stay exactly as you wrote them.",
      "`Light` windows open light, with no dark flash on reload, and new windows appear already in place with the right title bar. Provider logos that were nearly invisible on light sign-in tiles are now easy to see.",
      "Fewer stray scrollbars. Home scrolls when the window is short instead of hiding its top and bottom, and wide tables in chat scroll on their own while fitting the pane, without splitting words in narrow columns.",
      "A project that is slow to start on a busy machine now gets more time to come up instead of failing to open.",
    ],
  },
  {
    id: "local-2026-09-23-upstream-0702-gpt6-and-calmer-app",
    label: "Upstream 0.70.2, with GPT-6 Sol and Luna and a calmer app",
    date: "2026-09-23",
    items: [
      "`GPT-6 Sol` and `GPT-6 Luna` join `GPT-6 Astra` in the model menu, replacing the `GPT-5.6` family. Sol is a strong coder that reaches up to `ultra` effort, and Luna is the quick, inexpensive choice for lighter work. New OpenAI chats in your Local Fork still start on `GPT-6 Astra` unless you pick otherwise.",
      "API keys and passwords were already hidden from the agent. Now it also cannot overwrite a real key in your files with the hidden placeholder it was shown, so a routine edit to your `.env` or config leaves your actual secrets intact.",
      "Every button can now explain itself. Hover or tab onto a control and its `tooltip` appears in the app's own style, quickly as you move between buttons, and never when you did not ask for one.",
      "Always know where you are with the keyboard. Controls show a clear `focus ring`, and popups fade away instead of vanishing. Turn off `Animation effects` in Windows settings, or turn on `Reduce motion` on macOS, and those animations calm down for you.",
      "Errors wait for you. They stay on screen until you close them, and any notice holds still while you hover or focus it, so nothing important slips past while you are looking away.",
      "Swap arrows now appear on every pane in a grid, including the middle column of a `3x2` layout whose dividers were dragged a few pixels apart. Rows that line up by eye are treated as the same row.",
      "See why a task stopped. When a `Tasks` run ends early, the task now says why, such as `Last run stopped: it was cancelled.` Running or deleting a task also reports a clear failure instead of waiting forever when the run cannot start or the save fails.",
      "Settings and `Internet Radio` tell you what happened. Saving or loading shows its progress and any error, the `New project` folder preview follows a changed projects folder straight away, and pausing the radio on Windows really stops playback.",
      "A command that cannot start is now reported as a failure rather than looking like it quietly succeeded, and turning off network access also stops a web fetch that is already following redirects.",
    ],
  },
  {
    // Named 0.66.4 because that build was packaged but never installed; the
    // content covers upstream through 0.69.0. Keep the identifier: changing it
    // would present already-read notes as unread.
    id: "local-2026-09-22-upstream-0664-status-and-reading",
    label: "Upstream 0.69.0, with Claude Opus 5.5 and long sessions that keep their pace",
    date: "2026-09-22",
    items: [
      "Choose `Claude Opus 5.5` when a coding session runs long. Anthropic built it for exactly that, and it reasons adaptively at every level from `low` through `max` rather than being locked to one setting. It holds a `1M` token conversation, reads images, and costs less to run than the model it replaces. New `Anthropic` chats still start on `Claude Sonnet 5` unless you pick otherwise.",
      "`Grok 4.7` now starts your `xAI` chats in place of `4.6`. It keeps the same `500K` context and adds an extra-deep `xhigh` reasoning level for the problems that need more thought.",
      "Xiaomi's `MiMo V2.6` family replaces `V2.5`. `MiMo V2.6 Pro` starts your `Xiaomi` chats and can read screenshots and video clips alongside your code, `MiMo V2.6 Flash` keeps quick lookups inexpensive, and an `UltraSpeed` option is there when pace matters more than depth.",
      "A long session no longer slows to a crawl. Conversations are now shortened against a budget suited to the model before they ever get heavy, so the pace an hour into a large task holds up instead of degrading.",
      "Fewer phantom stalls on a large prompt. A big request is no longer abandoned after a fixed wait and restarted from the beginning; it gets the time the work actually needs, so you see fewer unexplained pauses and retries.",
      "Ask for UI and get genuine source rather than an invented lookalike. Your agent can inspect public `Bklit` and `Kokonut` components, `shadcn` source, and animation APIs, then plan and adopt that real source into your project. Adoption does not overwrite your existing files or install packages on its own.",
      "Animation that respects how you like to work. New `Motion` guidance means real animation APIs, your `reduced motion` preference honored, and animations cleaned up when a view closes.",
      "Ask for interfaces with fewer repeated descriptions and more consistent controls. The updated `UI skill` puts more emphasis on checking keyboard focus and dropdown behavior through actual interactions, not treating a screenshot as proof that everything works.",
      "Follow the work without reading every tool message. The `activity bar` now distinguishes checking code, retrying, reconnecting, waiting for you, and `Ken` reviewing. It keeps the result visible when work stops, and each pane follows its own conversation instead of borrowing another pane's progress.",
      "Read a fresh answer without inheriting yesterday's green check. Status separates checks from the current request from warnings about earlier work, and gives research and background jobs their own finish messages. Passing checks are not a claim that an update was released or installed.",
      "Watch a task list update as it happens. When your agent adds, finishes, or drops a task, the count in the header and an open `Tasks` view now change immediately, rather than waiting for the next background refresh or a manual reopen.",
      "Keep `Ken` and `Autopilot` focused on the work you asked for. Reviews retain your latest decisions and look for unfinished requirements rather than an endless list of optional improvements. Your Local Fork still waits for your approval before implementing a proposed plan.",
      "Make a `slash command` fit this invocation. An explicit choice of scope, format, or whether to edit takes priority over the template's default, while the rest of its procedure stays intact. Neither command text nor its arguments grant permission to use tools or skip an approval.",
      "Keep working through longer conversations. Automatic compaction can prepare a shorter history in the background, then use it at a safe boundary rather than interrupting a tool result. Your recent conversation and saved command invocations remain part of the continuation.",
      "Keep pictures with your chat in connected editors. `ACP` connections now forward screenshots and generated images both as they arrive and when saved history is reopened, instead of leaving the image behind.",
      "Start supported deep-thinking models at a more practical reasoning level. New chats use the model's default rather than automatically choosing its maximum, and `plan mode` limits deeper reasoning. A reasoning choice you saved still takes precedence where that model supports it.",
      "Choose a workspace that suits your eyes in `Settings > Appearance`. Switch between `Dark` and `Light`, adjust `Prose size`, `Letter spacing`, and `Paragraph spacing`, or limit the reading width in wide panes. Code and compact controls keep their sizing, and `Reset appearance defaults` gives you a clear way back.",
      "Keep your place while arranging conversations. Reading anchors, drafts, and focus stay with their pane through supported swaps and resizes, while saved appearance choices carry across windows. `Identity markers` and `Crisp reveal` offer another way to distinguish speakers and read streamed replies.",
      "Reach a brand-new model on the day it arrives. When `Anthropic` turns a request away because it expects a newer client than this app reports, the app now reads the version it asked for, adopts it straight away, and retries your message instead of repeating the refusal for up to a day. This was keeping `Claude Opus 5.5` unreachable behind an error saying the model was not supported.",
      "A provider refusal no longer disappears behind a blank finish. The agent can make one bounded recovery attempt when the provider's response allows it; a repeated refusal remains a clear error in the conversation. This does not override the provider's restrictions or promise that every request will succeed.",
      "Let scratch files stay out of your way. Temporary-file handling now accounts for the shell's scratch folder on Windows as well as platform temporary folders, while preserving checks that keep file access within the permitted locations.",
    ],
  },
  {
    id: "local-2026-09-18-upstream-0651-queues-and-discovery",
    label: "Upstream 0.65.1, with steadier queues and clearer next steps",
    date: "2026-09-18",
    items: [
      "Cancel the message you meant to cancel. When two queued prompts have the same text, removing one no longer removes the other's conversation bubble. The remaining prompt keeps its attachments and enhancements, and another pane's queue stays separate.",
      "Keep an accurate conversation when timing is close. If a queued message has already reached the agent, a late cancellation does not erase it. Delayed replies cannot bring a cancelled bubble back or replace a newer queue, and the queued label clears when a message starts running.",
      "Start with what your project needs in `Opportunities`, even before a scanner is configured. Discovery can suggest reusing a command, extending one, preparing something new, or leaving already-automated work alone. Scanner results stay separate from those suggestions, so finding a candidate is not proof that a command exists or is ready to run.",
      "Review a candidate before committing to it. Selecting an opportunity starts a read-only review; it does not create files or run the proposed work. A missing command needs a complete proposal before it can be ready for your next decision, and a finished review now returns its summary to the selected opportunity instead of leaving it looking unfinished.",
      "Keep earlier decisions in view. Recommendation history retains completed and dismissed choices and lets you browse older candidates without treating an old review as fresh permission. Changed project context calls for a new review; creating a command and executing it still require separate approvals.",
      "Manage your `Qwen Cloud` connection without exposing a saved key in the interface. Saving, replacing, or removing it refreshes connection and model availability across open windows. Changes wait while work is running, and a locally saved key is not presented as a remotely verified account or allowance.",
      "Read progress without guessing what finished. Replies keep the Local Fork's short-by-default style, with room for detail when you need it, while distinguishing work that is implemented, tested, committed, or released. There is no hard reply-length limit, and a successful check is not described as an installed update.",
    ],
  },
  {
    id: "local-2026-09-15-upstream-0650-reviewed-commands",
    label: "Upstream 0.65.0, with commands you can review and reuse",
    date: "2026-09-15",
    items: [
      "Find a useful starting point with `Opportunities`. Review the project setup before scanning, then choose `Approve and save setup` when it looks right. Add an optional focus with `/programmatic` to steer the advice without changing the scan or losing completed and dismissed history. Advice can compare available commands, suggest a manual alternative, or explain what is missing rather than forcing every task into a command.",
      "Turn a missing command into something you can reuse, with two separate decisions. Review the proposed command and helper contents before creation; existing files are not overwritten. Running an existing or newly created command needs its own approval for the selected contents and actions. Creating or successfully loading it does not prove its behavior or give it permission to run.",
      "Read the result without a second conversation spilling into yours. `Opportunities` shows a readable execution summary and `Evidence` with backend attribution and completed-tool details, while the child conversation stays out of your transcript. Direct command runs use the same separate session without receiving your chat history; this is not a filesystem sandbox.",
      "Keep the next decision within reach. Reconnecting to a still-running session restores live review questions and matching answer drafts without submitting them. Resizing a review keeps its focused option visible as you scroll, and prompts queued during an overlapping `Opportunities` report can continue when that report finishes instead of being left waiting.",
      "Get to the point sooner. Default replies now aim to be shorter while keeping essential context, risks, and verification. Ask for a full explanation whenever you need one; there is no hard length limit or reduction in the work requested.",
      "Give a stalled `OpenAI` chat one more chance. Through your ChatGPT connection, a rejected `encrypted content` replay gets one automatic recovery attempt using visible messages and tool results, without changing saved history. This targets that specific error, not every provider failure.",
      "Choose your button style with `GG UI` under `Settings > Effects`. Switch the metallic finish on or off, with your choice remembered across windows and restarts. Animated working indicators and the input glow return, while rounded button finishes follow their edges more cleanly when you zoom.",
    ],
  },
  {
    id: "local-2026-09-12-upstream-0634-reviews-and-replies",
    label: "Upstream 0.63.4, with reviews that stay in reach",
    date: "2026-09-12",
    items: [
      "Review without losing your conversation. `Pending reviews` keeps plan approvals and proposed `Roadmap` phases inside the pane, with room to read and scroll while your chat and draft stay in place. A missed notification can recover the same pending proposal while its session is still running; it does not create a second proposal or approve it for you.",
      "Finished an existing `Roadmap` phase? You can now ask the coding agent to record `Done` from your completion report, checking the phase's own goal and completion criteria rather than unrelated release gates. Supporting evidence is still required, and newly proposed phases still wait for your approval.",
      "Get an answer shaped around your question, not a fixed checklist. Replies now favor readable paragraphs and an actionable opening, with room for the detail your task needs instead of a rigid line limit or mandatory status label.",
      "Keep your intent when you use `Enhance?`. The rewrite instructions now make your questions, exclusions, and restart boundaries explicit, so polishing a request is not permission to add work or turn a question into an implementation task.",
      "Let your build finish. Foreground commands now run without a time limit unless one is explicitly requested, including commands that reuse a shell. A hidden five-minute cutoff no longer overrides that choice. You can still stop the work yourself.",
      "Long conversations keep a clearer trail of unfinished fixes. Failing test names now stay in the agent's compacted memory until matching passing results clear them, so shortening the conversation does not silently drop the failures it still needs to address.",
      "Replace repeated text without duplicating the replacement. Global `replace_all` edits now handle each match once, including replacements that contain the original text, rather than accidentally editing their own output.",
      "Read the conversation, not raw diagnostic dumps. Post-edit checks still send problems to the agent, but their internal output stays out of your chat. Your Local Fork also keeps automatic check reminders removed without calling failed or unfinished commands passed.",
      "Know an image limit before chasing another retry. `Flare` and `Sunburst` explain that `transparent backgrounds` are unavailable through your ChatGPT connection, rather than switching models or silently substituting an opaque image.",
    ],
  },
  {
    id: "local-2026-09-09-upstream-0630-images-and-prompts",
    label: "Upstream 0.63.0, with clearer prompts and image results",
    date: "2026-09-09",
    items: [
      "Sharpen your request without changing the mission. `Enhance?` respects your selected model and keeps questions, details, and exclusions in view. Empty or cut-short rewrites are rejected rather than replacing your draft.",
      "Image requests use `GPT Image 2.5 Flare` for creation and `Sunburst` for edits through your connected OpenAI account, even when your chat uses another provider. Saved originals are not resized to match your request. Size mismatches get a warning; exact sizing is not guaranteed, and transparent backgrounds are not supported.",
      "Pick up your images where you left off. Reopened chats keep multiple previews paired with their saved originals and retain image warnings. If generation or preview creation stops partway through, the result lists what was saved without retrying it. Deleted originals lose their open action, not their retained preview.",
      "A sent prompt should stay sent. Accepted prompts are saved before work begins, and pane-local drafts stay with their workspace instead of spilling into another pane. Regular sent prompts also get a distinct blue treatment without changing queued messages or question answers.",
      "Question cards wait for an accepted answer before looking settled. Busy controls and `Autopilot` keep their session boundaries, so a stale response cannot silently approve a newer request or start unrelated work.",
      "Repository references are easier to follow. Linked repository names take you to the source without losing the context of the result.",
      "Preview ready? Keep going without shutting it down. `Dev-server readiness` lets the agent check your page while the server stays running, without calling that ongoing command complete.",
      "Keep moving while `edit checks` run in the background. Delayed diagnostics still reach the agent without bringing back the Local Fork's removed automatic check reminders.",
    ],
  },
  {
    id: "local-2026-09-07-upstream-0621-and-roadmap-recovery",
    label: "Upstream 0.62.1, with steadier Roadmap updates",
    date: "2026-09-07",
    items: [
      "Stay signed in across windows and the `CLI`. When another session refreshes your login, this one now notices the replacement even when its timestamp looks unchanged, instead of hanging on to an old login.",
      "Less work before you get to yours. `What's new` and release histories now load when needed rather than with your workspace. Empty-input hints stop animating while you type, focus the composer, or leave a pane inactive.",
      "A refused `Roadmap` update no longer looks saved. If another session owns the phase or the plan changed while work was running, the agent gets the reason instead of a success message. Newer progress stays in place.",
      "Recovering `Project Notes` shouldn’t undo newer work. A delayed recovery response now leaves newer edits alone and checks the latest saved notes before trying again. Notes from an unsupported app version stay untouched rather than falling back to an older local copy.",
      "Your approval still starts the work. An approved plan carries its instructions into the working session without letting a reviewer start it for you. Completed `Roadmap` activity also keeps its `Done` label when reopening older sessions.",
    ],
  },
  {
    id: "local-2026-08-29-roadmap-completion-fails-closed",
    label: "Upstream 0.62.0, still your Local Fork",
    date: "2026-09-06",
    items: [
      "The companion apps `Boss`, `Editor`, `Premiere panel`, `Voice`, and `Eyes` are retired from this workspace. GG Coder’s terminal and desktop app remain, along with your Local Fork customizations. Boss’s source is saved as a local research reference—not an actively maintained app.",
      "A plain question should get an answer, not an old check reminder. Follow-up questions now leave earlier verification work quiet without calling it passed. Start changing code again and the reminders return; failed or unfinished checks still need attention.",
      "Shorter output shouldn’t hide a failed check. Supported checks piped through `tail` now keep the failure visible, while fresh passing checks on newer code can clear an older failure. A different green command on unchanged code doesn’t erase a red result, and a persistent shell isn’t accepted as a finished check.",
      "Stuck repeating the same approach? GG Coder can ask your current model for a second look and suggest a different next step. These advisory loop checks run at most twice per run and use additional model usage. A timeout or cancellation aborts the request, and late advice can’t spill into your next prompt.",
      "Substantial `Ideal?` reviews can get a fresh pair of eyes from the same model, with read-only tools and no permission to change files. The reviewer may read documentation online and uses additional model usage. If it can’t finish within two minutes, the main review continues without treating a still-running helper as finished. Its findings never replace the file reads and checks the main agent still owes you.",
      "Your `OpenAI` agents now get clearer instructions for every tool call, including which details are required. That helps avoid malformed requests and wasted retries, while other providers keep the settings that work for them.",
      "See how your build is doing without leaving your workspace. The live `CI` chip now shows running, passing, or failing checks in your title bar. Click it to open `GitHub Actions` when you need the details.",
      "`Ken` can finish reviewing a plan without starting the build for you. The plan stays ready while you decide whether to revise it or move ahead, so a reviewer’s approval never replaces your own.",
      "An expired question no longer looks ready to answer. When `/programmatic-run` times out waiting for approval, its question card closes without closing other live questions. Answers only show as sent once accepted, so a refused answer never looks like permission to proceed.",
      "Run one opportunity without bringing your whole chat along. `/programmatic-run` asks you to approve the chosen specialist and scope, then runs it separately. Research stays read-only, and file changes need further approval. `Tauri` setup can inspect your app in that separate run, with fresh approval for each setup, calibration, or packaging action—not access to unrelated tools.",
      "Approved changes to project settings no longer leave a finished or interrupted run stuck after cleanup. Approve a refreshed scan profile before running against changed settings; interrupted work never restarts on its own. If background-process cleanup cannot be confirmed, the run stays unfinished and another opportunity cannot start in that project.",
      "Your `Codex` context choice now stays with the session. Pick `Stable` or `Experimental` before the conversation starts; follow-ups and resumed chats keep that choice, while Ken’s reviews run separately from your working chat.",
      "Stopping work should stop its helpers too. Persistent shells now use the same confirmed cleanup as other managed commands, including Windows Git Bash helpers that outlive their original parent. Cleanup failures keep work unfinished instead of pretending everything stopped, without targeting unrelated older processes. A failed launch check still leaves your other apps alone, and earlier update decisions stay available if you need another try.",
      "Can’t load, run, or delete a task? `Tasks` now keeps the window open and explains the failure instead of silently closing or clearing your list. You can see what happened before deciding what to try next.",
    ],
  },
  {
    id: "local-2026-08-28-roadmap-and-streaming",
    label: "August 28 update",
    date: "2026-08-28",
    items: [
      "One clear next step? `Roadmap` can get moving on its own. If there’s a choice to make, it waits for you—and manual `Ken` still waits for `Start`.",
      "Follow the answer as it arrives. Replies now unfold smoothly and stay pinned, without taking over the rest of your multi-pane workspace.",
    ],
  },
  {
    id: "local-2026-08-26-packaging-and-review-recovery",
    label: "August 26 update",
    date: "2026-08-26",
    items: [
      "Less installer busywork. Set up packaging once for a supported desktop app, then let GG Coder prepare and check repeat builds for you.",
      "A missing review shouldn’t leave you stuck. `Roadmap` now retries a missing or outdated final review once. Still blocked? The recovery message keeps the details and points you to the next step.",
    ],
  },
  {
    id: "local-2026-08-25-ui-and-update-reliability",
    label: "Local Fork",
    date: "2026-08-25",
    items: [
      "See what changed—and why. The new `Decisions` tab explains which local choices survived an update and which upstream improvements came along.",
      "Sent a prompt and got nothing back? Submission errors now show up right in the conversation, instead of leaving you wondering whether anything happened.",
      "Less clicking around your `Roadmap`. Expand a card where it sits, take the next action, and keep the check results right there with the work.",
      "`Done` should mean done. Roadmap work now needs its final review and fresh passing checks before it can cross the finish line. An earlier green result isn’t enough if the work changed afterward.",
      "Update, then get back to it. Local Fork checks the installer, closes cleanly, and reopens with your existing profile after installation.",
      "A failed runtime update no longer takes the working version with it. The new build is checked before it replaces the old one; if those checks fail, the previous version stays available instead.",
      "One less nag in the footer. Local Fork builds no longer show the automatic-update banner meant for the official app.",
    ],
  },
  {
    id: "local-2026-08-23-protected-updates",
    label: "August 23 update",
    date: "2026-08-23",
    items: [
      "Your unfinished work comes with you. Local updates save it before bringing in upstream changes and restore it afterward. Recovery details stay available, and a failed check stops the update from claiming it’s ready.",
      "No more wondering whether a Windows update finished. You now get a clear result and a way to retry when something needs attention.",
    ],
  },
  {
    id: "local-2026-08-22-roadmap-reviews",
    label: "August 22 update",
    date: "2026-08-22",
    items: [
      "The plan shouldn’t get lost once work starts. `Roadmap` now keeps your approved plan and its completion checks attached throughout the run. The final review checks the result against that plan before calling the work done.",
      "Connect your project tools and keep going. They can now start, report status, and shut down from the desktop app—no restart needed.",
    ],
  },
];
