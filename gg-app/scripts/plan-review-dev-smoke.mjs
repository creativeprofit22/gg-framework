// Native check: a plan shows its Approve and Feedback decisions in the real desktop window,
// whether its plan_exit arrives or is lost (recovered from the daemon's saved plan at run end).
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runCrossPaneProjectIsolationSmoke } from "./cross-pane-project-isolation-dev-smoke.mjs";

const { values: args } = parseArgs({ options: { identity: { type: "string" } } });
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const out = resolve(repoRoot, ".gg/eyes/out/plan-review-native", String(Date.now()));
await mkdir(out, { recursive: true });

const PANE = "pane-b";
const evidence = {
  boundary:
    "Isolated Windows developer Tauri WebView2 (visible), real Rust IPC and event forwarding, credential-free fixture daemon. Viewports set by CDP device-metrics emulation. No real provider or installed app.",
  checks: [],
  cleanup: { status: "not-reached" },
  status: "running",
  stage: "fixture-start",
};

async function waitFor(label, check, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last?.ok) return last;
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error(`${label}: ${JSON.stringify(last)}`);
}

// Reads the pane's plan review: expanded state, marker text, and whether each decision is hit-testable on screen.
const readPlan = (client) =>
  client.evaluate(`(() => {
    const pane = document.querySelector("#workspace-pane-${PANE}");
    const trigger = [...(pane?.querySelectorAll("button") ?? [])].find((b) => /^Plan approval required/.test(b.textContent.trim()) || /^Plan approval required/.test(b.getAttribute("aria-label") ?? ""));
    const review = pane?.querySelector(".plan-review");
    const visible = (name) => {
      const button = [...(review?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === name);
      if (!button) return "missing";
      const box = button.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      const hit = document.elementFromPoint(x, y);
      return box.height > 0 && y >= 0 && y <= innerHeight && x >= 0 && x <= innerWidth && hit && button.contains(hit) ? "visible" : "hidden@" + Math.round(x) + "," + Math.round(y) + "/" + innerWidth + "x" + innerHeight + " under " + (hit ? hit.tagName + "." + String(hit.className).slice(0, 60) : "nothing");
    };
    return {
      layout: document.querySelector(".studio-win")?.dataset.layout ?? null,
      size: innerWidth + "x" + innerHeight,
      expanded: trigger?.getAttribute("aria-expanded") ?? null,
      text: (review?.textContent ?? "").match(/(LOST|ARRIVED)-PLAN-MARKER/)?.[0] ?? null,
      approve: visible("Approve"),
      feedback: visible("Feedback"),
    };
  })()`);

async function expectPlan(client, label, marker) {
  const seen = await waitFor(label, async () => {
    const plan = await readPlan(client);
    return {
      ...plan,
      ok:
        plan.expanded === "true" &&
        plan.text === marker &&
        plan.approve === "visible" &&
        plan.feedback === "visible",
    };
  });
  evidence.checks.push(
    `${label}: open, ${marker}, Approve and Feedback on screen (${seen.size}, layout ${seen.layout})`,
  );
  return seen;
}

async function screenshot(client, name) {
  const shot = await client.send("Page.captureScreenshot", { format: "png" });
  await writeFile(resolve(out, `${name}.png`), Buffer.from(shot.data, "base64"));
}

async function viewport(client, width, height) {
  await client.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await new Promise((done) => setTimeout(done, 600));
}

async function prompt(client, text) {
  await client.evaluate(
    `window.__TAURI_INTERNALS__.invoke("agent_prompt", { paneId: ${JSON.stringify(PANE)}, text: ${JSON.stringify(text)}, attachments: [], meta: null })`,
  );
}

async function verifyWorkspace({ client }) {
  await viewport(client, 1280, 800);
  evidence.stage = "lost-plan-exit";
  await prompt(client, "scene:planlost");
  await expectPlan(
    client,
    "1280x800 plan recovered after its plan_exit was lost",
    "LOST-PLAN-MARKER",
  );
  await screenshot(client, "recovered-1280x800");

  evidence.stage = "fold";
  await client.evaluate(`(() => {
    const pane = document.querySelector("#workspace-pane-${PANE}");
    const trigger = [...pane.querySelectorAll("button")].find((b) => b.getAttribute("aria-expanded") === "true" && /Plan approval required/.test((b.textContent ?? "") + (b.getAttribute("aria-label") ?? "")));
    trigger.click();
    return true;
  })()`);
  await waitFor("plan folds", async () => ({
    ...(await readPlan(client)),
    ok: (await readPlan(client)).expanded === "false",
  }));
  evidence.checks.push("Folding the plan works (header click sets aria-expanded=false)");

  evidence.stage = "arrived-plan";
  await prompt(client, "scene:plan");
  await expectPlan(client, "1280x800 new plan opens itself on arrival", "ARRIVED-PLAN-MARKER");
  await screenshot(client, "arrived-1280x800");

  for (const [width, height, name] of [
    [980, 760, "rail"],
    [390, 844, "solo"],
  ]) {
    evidence.stage = `viewport-${name}`;
    await viewport(client, width, height);
    const before = await readPlan(client);
    if (before.approve !== "visible" && name === "solo") {
      // Stacked panes this small leave the plan box under 200px: its decisions sit lower in its own scroll area.
      evidence.checks.push(
        `${width}x${height} (${before.layout}, panes stacked): decisions need a scroll inside the plan box (${before.approve})`,
      );
      await client.evaluate(
        `(() => { const panel = document.querySelector("#workspace-pane-${PANE} .review-dock-panel:not([hidden])"); panel.scrollTop = panel.scrollHeight; return true; })()`,
      );
    }
    const seen = await expectPlan(
      client,
      `${width}x${height} plan decisions ${before.approve === "visible" ? "on screen" : "reachable after that scroll"}`,
      "ARRIVED-PLAN-MARKER",
    );
    if (seen.layout !== name)
      throw new Error(`expected ${name} layout at ${width}x${height}, saw ${seen.layout}`);
    await screenshot(client, `arrived-${width}x${height}`);
  }
  await client.send("Emulation.clearDeviceMetricsOverride");
  evidence.stage = "owned-process-cleanup";
}

try {
  await runCrossPaneProjectIsolationSmoke({
    identity: args.identity,
    stateScenes: true,
    visual: true,
    verifyWorkspace: async (context) => {
      try {
        await verifyWorkspace(context);
      } catch (error) {
        await screenshot(context.client, `failed-${evidence.stage}`).catch(() => {});
        evidence.assertion = String(error instanceof Error ? error.message : error).slice(0, 800);
        throw error;
      }
    },
    onCleanup: (cleanup) => {
      evidence.cleanup = cleanup;
    },
  });
  if (evidence.cleanup.status !== "passed") throw new Error("owned-process cleanup did not pass");
  evidence.status = "passed";
} catch (error) {
  evidence.status = "failed";
  // First line only: the rest carries raw developer logs and profile paths.
  console.error(
    String(error instanceof Error ? error.message : error)
      .split("\n")[0]
      .slice(0, 300),
  );
  // The shared launcher's error carries raw developer logs and profile paths; keep only our verdicts.
  evidence.error = "Native fixture or check failed; inspect stage, assertion and cleanup verdict.";
  process.exitCode = 1;
} finally {
  await writeFile(resolve(out, "result.json"), JSON.stringify(evidence, null, 2));
  console.log(
    JSON.stringify(
      {
        status: evidence.status,
        stage: evidence.stage,
        assertion: evidence.assertion,
        output: out,
      },
      null,
      2,
    ),
  );
}
