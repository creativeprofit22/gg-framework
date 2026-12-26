import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  astraVisualScenarios,
  assertAstraVisualState,
  ensureMoreOpen,
  initScript,
  requireVisualFixtureUrl,
  responses,
} from "./capture-screenshots.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "../..");
const defaultOutputDir = resolve(projectRoot, ".gg/screenshots");
const promptBodies = [
  "  Implement café 日本語\n\n    Preserve indentation",
  "Second independent prompt\n" + "Full source content. ".repeat(80),
];
const appUrl = requireVisualFixtureUrl(process.env.GG_SHOT_URL ?? "http://localhost:1420");

function copiedStatus(block) {
  return block.getByRole("status").filter({ hasText: /^Prompt copied\.$/ });
}

async function armDelayedCopy(page) {
  await page.evaluate(() => {
    window.__delayNextCopy = true;
  });
}

async function verifyPendingCopyAndRelease(page, blocks, block) {
  await page.waitForFunction(() => typeof window.__releaseCopy === "function");
  await block.getByRole("button", { name: "Copying prompt…", exact: true }).waitFor();
  // The previous block remains successful while this write is explicitly held.
  assert.equal(await copiedStatus(blocks.first()).count(), 1);
  assert.equal(await copiedStatus(block).count(), 0);
  assert.equal(await block.locator(".ken-prompt-copy").isDisabled(), true);
  await page.evaluate(() => window.__releaseCopy());
}

function assertContained(metrics, containerName, childName) {
  const container = metrics[containerName];
  const child = metrics[childName];
  assert.ok(container, `Missing ${containerName} metrics`);
  assert.ok(child, `Missing ${childName} metrics`);
  assert.ok(
    child.right <= container.right && child.left >= container.left,
    `${childName} (${child.left}..${child.right}) escaped ${containerName} (${container.left}..${container.right})`,
  );
  assert.ok(
    child.scrollWidth <= child.clientWidth,
    `${childName} overflows: clientWidth=${child.clientWidth}, scrollWidth=${child.scrollWidth}`,
  );
}

// Clockwork parts whose ::before is a baked contact shadow: it spills past its host by design.
const contactShadows =
  ".world-clockwork :is(.clk-knob, .clk-new-lever, .clk-title-plate, .clk-lever, .clk-selector, .clk-selector-plate, .clk-dispatch-field, .clk-ticker-tape, .clk-code-plate-rim, .clk-order-slip)::before";

async function elementMetrics(page, selectors) {
  return page.evaluate(
    ({ entries, shadows }) => {
      const measured = {};
      // The page itself is measured with the shadows: they must never make it scroll.
      const pageScrollWidth = document.documentElement.scrollWidth;
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`${shadows} { display: none !important; }`);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      for (const [name, selector] of Object.entries(entries)) {
        const element = document.querySelector(selector);
        if (!(element instanceof HTMLElement)) continue;
        const rect = element.getBoundingClientRect();
        measured[name] = {
          clientWidth: element.clientWidth,
          scrollWidth: element === document.documentElement ? pageScrollWidth : element.scrollWidth,
          left: Math.round(rect.left * 100) / 100,
          right: Math.round(rect.right * 100) / 100,
          width: Math.round(rect.width * 100) / 100,
        };
      }
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
      return measured;
    },
    { entries: selectors, shadows: contactShadows },
  );
}

// Geometry alone misses overlays, opacity and clipping that never changes document width.
export async function assertControlReachable(control, label) {
  // A dismissing modal's view transition (~160ms, unchanged since before
  // upstream 0.91) overlays the whole page and takes every hit test. Measure
  // the settled layout: nobody can click through that fade either.
  const page = control.page();
  await page.waitForFunction(() => !document.activeViewTransition, null, {
    timeout: 3_000,
  });
  // A live tooltip is position:fixed at its anchor's spot when it opened (e.g.
  // Copy's own hint, shown the instant Tab lands on it). Scrolling below moves
  // the control, but the layer only hides the hint on the next frame's scroll
  // event, so sampling could race into a stale hint. Dismiss it first; any hint
  // re-shown by focus() is then placed after the scroll, and still counts.
  if ((await page.locator(".gg-tooltip:not([data-leaving])").count()) > 0) {
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    // A hint that blur can't dismiss (another control's hover) is a real
    // occluder: fall through and let the sampling below report it by name.
    await page
      .waitForFunction(() => !document.querySelector(".gg-tooltip:not([data-leaving])"), null, {
        timeout: 3_000,
      })
      .catch(() => {});
  }
  await control.scrollIntoViewIfNeeded({ timeout: 3_000 });
  // Center the target instead of leaving it fractionally outside an edge after
  // Chromium rounds nested scroll offsets. The containment gate remains exact.
  await control.evaluate((element) =>
    element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }),
  );
  await control.focus();
  const problems = await control.evaluate((element) => {
    const failures = [];
    const rect = element.getBoundingClientRect();
    if (document.activeElement !== element) failures.push("not focused");
    if (element.matches(":disabled")) failures.push("disabled");
    if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
      failures.push("not visible");
    if (rect.width <= 0 || rect.height <= 0) failures.push("empty rectangle");
    if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight)
      failures.push(
        `viewport clipping: ${JSON.stringify(rect.toJSON())}, ${innerWidth}×${innerHeight}`,
      );
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      const bounds = ancestor.getBoundingClientRect();
      const scaleX = ancestor.offsetWidth ? bounds.width / ancestor.offsetWidth : 1;
      const scaleY = ancestor.offsetHeight ? bounds.height / ancestor.offsetHeight : 1;
      const left = bounds.left + ancestor.clientLeft * scaleX;
      const top = bounds.top + ancestor.clientTop * scaleY;
      const right = left + ancestor.clientWidth * scaleX;
      const bottom = top + ancestor.clientHeight * scaleY;
      // Subpixel clientWidth rounding may differ by less than one rendered pixel.
      if (
        (style.overflowX !== "visible" && (rect.left < left - 1 || rect.right > right + 1)) ||
        (style.overflowY !== "visible" && (rect.top < top - 1 || rect.bottom > bottom + 1))
      )
        failures.push(
          `ancestor clipping: ${ancestor.tagName}.${ancestor.className} (${left},${top})..(${right},${bottom}), scrollHeight=${ancestor.scrollHeight}`,
        );
    }
    // Sample inside rounded button corners; rectangular containment is checked above.
    for (const x of [0.2, 0.5, 0.8].map((fraction) => rect.left + rect.width * fraction)) {
      for (const y of [0.2, 0.5, 0.8].map((fraction) => rect.top + rect.height * fraction)) {
        const hit = document.elementFromPoint(x, y);
        if (!element.contains(hit)) {
          // Name the target's own hit-testing blockers too: an inert or
          // pointer-events:none ancestor makes the point fall through to <html>.
          const blockers = [];
          for (let node = element; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            const reasons = [
              node.inert && "inert",
              style.pointerEvents === "none" && "pointer-events:none",
              style.clipPath !== "none" && `clip-path:${style.clipPath}`,
              style.maskImage !== "none" && "mask",
              style.contentVisibility !== "visible" &&
                `content-visibility:${style.contentVisibility}`,
            ].filter(Boolean);
            if (reasons.length > 0)
              blockers.push(
                `${node.tagName}.${String(node.className).slice(0, 40)}[${reasons.join(",")}]`,
              );
          }
          const stack = document
            .elementsFromPoint(x, y)
            .slice(0, 4)
            .map((node) => `${node.tagName}.${String(node.className).slice(0, 40)}`);
          failures.push(
            `occluded at ${x},${y} by ${hit?.tagName}.${hit?.className}` +
              (blockers.length > 0 ? ` (target blocked by ${blockers.join(" < ")})` : "") +
              ` [stack: ${stack.join(" > ")}]`,
          );
        }
      }
    }
    return failures;
  });
  assert.ok(problems.length === 0, `${label}: ${problems.join("; ")}`);
}

async function assertClippedControlRejected(page) {
  await page.evaluate(() => {
    const container = document.createElement("div");
    container.id = "fixture-clipped-control";
    container.style.cssText =
      "position:fixed;left:10px;top:10px;width:20px;height:40px;overflow:clip;z-index:999999";
    container.innerHTML = '<button style="width:100px;height:30px">Clipped Copy</button>';
    document.body.append(container);
  });
  try {
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
      true,
    );
    await assert.rejects(
      assertControlReachable(
        page.locator("#fixture-clipped-control button"),
        "deliberately clipped Copy",
      ),
      /ancestor clipping: DIV/,
    );
  } finally {
    await page.locator("#fixture-clipped-control").evaluate((element) => element.remove());
  }
}

async function verifyPromptControls(page, width, mode, screenshot, outputDir, screenshots) {
  const failures = [];
  const verify = async (label, action) => {
    try {
      await action();
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
      if (label.startsWith("Continuation cancel")) {
        const cancel = page
          .locator(".continuation-confirmation")
          .getByRole("button", { name: "Cancel", exact: true });
        if (await cancel.count()) await cancel.evaluate((element) => element.click());
      }
    }
  };
  await closeMore(page);
  await verify(`${mode} document width`, async () => {
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
      true,
    );
  });
  for (const control of await page
    .locator(".chat-head button, .workspace-pane-actions button")
    .all()) {
    if (await control.isVisible()) {
      await verify(`${mode} header ${await control.getAttribute("title")}`, () =>
        assertControlReachable(control, `${mode} header control`),
      );
    }
  }
  for (let index = 0; index < promptBodies.length; index++) {
    const block = page.locator(".ken-prompt-block").nth(index);
    for (const control of await block.locator(".ken-prompt-actions button").all()) {
      await verify(`${mode} prompt ${index} readable action`, async () => {
        await assertControlReachable(control, `${mode} prompt action`);
        const fragmented = await control.evaluate((element) => {
          const words = [];
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            for (const match of node.textContent.matchAll(/\S+/g)) {
              const range = document.createRange();
              range.setStart(node, match.index);
              range.setEnd(node, match.index + match[0].length);
              if (range.getClientRects().length > 1) words.push(match[0]);
            }
          }
          return words;
        });
        assert.deepEqual(fragmented, [], "action label words must not fragment across lines");
      });
    }
    await verify(`Continuation cancel ${index}`, async () => {
      await page.evaluate(() => {
        window.__continuationCalls = [];
        if (window.__trackContinuationCalls) return;
        window.__trackContinuationCalls = true;
        const invoke = window.__TAURI_INTERNALS__.invoke;
        window.__TAURI_INTERNALS__.invoke = (command, args) => {
          if (["agent_continuation_handoff", "agent_commit_continuation"].includes(command)) {
            window.__continuationCalls.push(command);
          }
          return invoke(command, args);
        };
      });
      const fresh = block.getByRole("button", { name: "New session", exact: true });
      await assertControlReachable(fresh, `${mode} New session ${index}`);
      await page.keyboard.press("Enter");
      const preview = page.getByLabel("Selected continuation prompt");
      await preview.waitFor();
      assert.equal(await preview.textContent(), promptBodies[index]);
      const destination = page.getByRole("combobox", { name: "Destination context mode" });
      await assertControlReachable(destination, `${mode} destination context mode`);
      const initial = await destination.inputValue();
      await destination.click();
      await page.keyboard.press("Escape");
      await page.keyboard.press(initial === "stable" ? "ArrowDown" : "ArrowUp");
      await page.keyboard.press("Enter");
      assert.equal(
        await destination.inputValue(),
        initial === "stable" ? "experimental" : "stable",
      );
      const cancel = page
        .locator(".continuation-confirmation")
        .getByRole("button", { name: "Cancel", exact: true });
      await assertControlReachable(cancel, `${mode} continuation Cancel`);
      await page.keyboard.press("Enter");
      await preview.waitFor({ state: "detached" });
      assert.deepEqual(await page.evaluate(() => window.__continuationCalls), []);
    });
    const save = block.getByRole("button", { name: "Save to Notes", exact: true });
    await verify(`Save ${index}`, async () => {
      await assertControlReachable(save, `${mode} Save ${index}`);
      await page.keyboard.press(index === 0 ? "Enter" : "Space");
      await page.waitForFunction(
        (id) => document.getElementById(id) !== null,
        await save.getAttribute("aria-controls"),
      );
      assert.equal(await save.getAttribute("aria-expanded"), "true");
      const back = block.getByRole("button", { name: "Back", exact: true });
      await assertControlReachable(back, `${mode} Save Back ${index}`);
      await page.keyboard.press("Enter");
      await block.locator(".ken-prompt-action-panel").waitFor({ state: "detached" });
    });
    await verify(`Copy ${index}`, async () => {
      const copy = block.locator(".ken-prompt-copy");
      await assertControlReachable(save, `${mode} Save→Copy ${index}`);
      await page.keyboard.press("Tab");
      assert.equal(
        await copy.evaluate(
          (element) => document.activeElement === element && element.matches(":focus-visible"),
        ),
        true,
      );
      await assertControlReachable(copy, `${mode} Copy ${index}`);
      await page.evaluate(() => {
        window.__copiedSource = null;
      });
      await armDelayedCopy(page);
      await page.keyboard.press(index === 0 ? "Space" : "Enter");
      await page.waitForFunction(() => typeof window.__releaseCopy === "function");
      assert.equal(
        await copiedStatus(block).count(),
        0,
        "pending copy must clear this block's success",
      );
      assert.equal(await page.evaluate(() => window.__copiedSource), null);
      await page.evaluate(() => window.__releaseCopy());
      await copiedStatus(block).waitFor();
      await page.waitForFunction((body) => window.__copiedSource === body, promptBodies[index]);
      assert.equal(
        (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n"),
        promptBodies[index],
      );
    });
    if (screenshot) {
      const output = resolve(outputDir, `prompt-${mode}-${width}-${index}.png`);
      await page.screenshot({ path: output });
      screenshots.push(output);
    }
  }
  await verify("Context profile", async () => {
    await ensureMoreOpen(page);
    // The native select is a transparent overlay (`.model-select`, opacity 0)
    // over its visible face, so check what users see plus keyboard focus.
    const face = page.locator(".astra-control-group .model-picker .model-select-text");
    const selector = page.locator(
      '.astra-control-group select[aria-label="OpenAI Codex context profile"]',
    );
    await face.scrollIntoViewIfNeeded({ timeout: 3_000 });
    await selector.focus();
    const problems = await page.evaluate(() => {
      const failures = [];
      const visible = document.querySelector(
        ".astra-control-group .model-picker .model-select-text",
      );
      const select = document.querySelector(
        '.astra-control-group select[aria-label="OpenAI Codex context profile"]',
      );
      const rect = visible?.getBoundingClientRect();
      if (!visible?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
        failures.push("face not visible");
      if (!rect || rect.width <= 0 || rect.height <= 0) failures.push("empty face");
      else if (
        rect.left < 0 ||
        rect.top < 0 ||
        rect.right > innerWidth ||
        rect.bottom > innerHeight
      )
        failures.push(
          `face clipped: ${JSON.stringify(rect.toJSON())}, ${innerWidth}×${innerHeight}`,
        );
      if (document.activeElement !== select) failures.push("select not focusable");
      if (select?.matches(":disabled")) failures.push("disabled");
      return failures;
    });
    assert.deepEqual(problems, [], `${mode} context profile`);
  });
  if (screenshot) {
    const output = resolve(outputDir, `prompt-${mode}-context-${width}.png`);
    await page.screenshot({ path: output });
    screenshots.push(output);
  }
  return { width, mode, failures };
}

// The More panel overlays the transcript; close it before checking transcript
// controls so it cannot occlude them.
async function closeMore(page) {
  const close = page.locator('.deck-panel-host button[aria-label="Close More"]');
  if (await close.count()) {
    // Setup step only (not a reachability claim); works even under CSS zoom.
    await close.first().evaluate((element) => element.click());
    await page.locator('.deck-pad[aria-label="More"]').waitFor({ state: "detached" });
  }
}

async function applyAstraScenario(page, scenario) {
  const { accountId, contextTokens, contextWindow, openAICodexContextProfile } = scenario.state;
  await page.evaluate(
    ({ extras, running }) => {
      window.__ggEmit?.("run_end", {});
      window.__ggEmit?.("extras", extras);
      if (running) window.__ggEmit?.("run_start", {});
    },
    {
      extras: {
        accountId,
        contextTokens,
        contextWindow,
        openAICodexContextProfile,
        openAICodexContextProfileEligibility: { canChange: true },
      },
      running: scenario.controls === "disabled",
    },
  );
  await page.waitForTimeout(150);
}

async function verifyContextSelectorFocus(page, pane = page) {
  await ensureMoreOpen(page, pane);
  const selector = pane.getByRole("combobox", { name: "OpenAI Codex context profile" });
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === "agent_set_context_profile"
        ? Promise.resolve({ openAICodexContextProfile: args.profile, contextWindow: 1_000_000 })
        : invoke(command, args);
  });
  await selector.click();
  await page.keyboard.press("Escape");

  assert.equal(
    await selector.evaluate((element) => document.activeElement === element),
    true,
    "Clicking the native context selector must retain keyboard focus",
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  assert.equal(
    await selector.evaluate((element) => document.activeElement === element),
    true,
    "Window focus must not steal focus from the native context selector",
  );
  await applyAstraScenario(page, astraVisualScenarios[0]);
  assert.equal(
    await selector.evaluate((element) => document.activeElement === element),
    true,
    "Extras must preserve native context selector focus",
  );
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  assert.equal(await selector.inputValue(), "experimental");
  await selector.click();
  await page.keyboard.press("Escape");
  // In headless Chromium this Escape can reach the deck (no OS popup consumes
  // it) and close the More panel that now hosts the selector. Focus retention
  // was already proven above; reopen and refocus so the round-trip back to
  // "stable" is still exercised by keyboard.
  if (!(await pane.locator('.deck-pad[aria-label="More"]').count())) {
    await ensureMoreOpen(page, pane);
    await selector.focus();
  }
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  assert.equal(await selector.inputValue(), "stable");
}

export async function runWorkspaceNarrowVisualFixture({
  outputDir = defaultOutputDir,
  screenshot = true,
  url = appUrl,
} = {}) {
  const fixtureUrl = requireVisualFixtureUrl(url);
  if (screenshot) await mkdir(outputDir, { recursive: true });
  // Headless Chromium creates no visible OS window; the native app is never launched.
  // Full Chromium supports headless MV3 extensions. Empty userDataDir creates a
  // disposable profile; context.close removes it. No production browser/app data.
  // https://playwright.dev/docs/chrome-extensions
  const extensionDir = resolve(here, "fixtures/browser-zoom");
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    viewport: { width: 320, height: 700 },
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const setBrowserZoom = async (page, factor) => {
      const baseline = await page.evaluate(() => ({
        width: innerWidth,
        height: innerHeight,
        dpr: devicePixelRatio,
      }));
      const actual = await worker.evaluate(
        async ({ url, factor }) => {
          const tabs = (await chrome.tabs.query({})).filter((tab) => tab.url === url);
          if (tabs.length !== 1) throw new Error("Expected exactly one fixture tab");
          const id = tabs[0].id;
          // Automatic mode is browser-managed page zoom, not pinch or CSS zoom.
          await chrome.tabs.setZoomSettings(id, { mode: "automatic", scope: "per-tab" });
          await chrome.tabs.setZoom(id, factor);
          return chrome.tabs.getZoom(id);
        },
        { url: page.url(), factor },
      );
      assert.equal(actual, factor);
      const ratio = factor === 2 ? 2 : 0.5;
      await page.waitForFunction(
        ({ width, height, dpr, ratio }) =>
          Math.abs(innerWidth - width / ratio) <= 1 &&
          Math.abs(innerHeight - height / ratio) <= 1 &&
          Math.abs(devicePixelRatio - dpr * ratio) < 0.01,
        { ...baseline, ratio },
      );
      return {
        factor: actual,
        ...(await page.evaluate(() => ({
          width: innerWidth,
          height: innerHeight,
          dpr: devicePixelRatio,
        }))),
      };
    };
    await context.addInitScript(initScript, {
      responses: {
        ...responses,
        agent_state: {
          ...astraVisualScenarios[0].state,
          openAICodexContextProfileEligibility: { canChange: true },
        },
        agent_history: {
          history: promptBodies.map((text) => ({
            role: "assistant",
            ken: true,
            text: `\`\`\`prompt\n${text}\n\`\`\``,
          })),
        },
        agent_sessions: { sessions: [] },
        agent_pane_restore: 1,
      },
      appVersion: "0.29.0",
    });
    await context.addInitScript(() => {
      localStorage.setItem(
        "gg-workspace-layout-recursive:main",
        JSON.stringify({
          version: 9,
          root: { type: "leaf", paneId: "primary" },
          focusedPaneId: "primary",
          panes: {
            primary: {
              kind: "agent",
              mode: "code",
              cwd: "/Users/demo/projects/aurora-store",
              sessionPath: null,
            },
          },
        }),
      );
      const focus = new URL(location.href).searchParams.get("focus-fixture");
      if (focus !== null) {
        const key = "gg-workspace-layout-recursive:main";
        const layout = JSON.parse(localStorage.getItem(key));
        layout.root = {
          type: "split",
          direction: "horizontal",
          size: { type: "ratio", value: 0.5 },
          first: { type: "leaf", paneId: "primary" },
          second: { type: "leaf", paneId: "secondary" },
        };
        layout.panes.secondary = { ...layout.panes.primary };
        layout.focusedPaneId = focus === "true" ? "primary" : "secondary";
        localStorage.setItem(key, JSON.stringify(layout));
      }
    });
    const page = await context.newPage();
    await page.goto(fixtureUrl, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".chat-head .title-pins");
    await page.waitForTimeout(1_000);

    const focusFailures = [];
    for (const initiallyFocused of [true, false]) {
      const focusPage = await context.newPage();
      try {
        await focusPage.setViewportSize({ width: 1440, height: 900 });
        const focusUrl = new URL(fixtureUrl);
        focusUrl.searchParams.set("focus-fixture", String(initiallyFocused));
        await focusPage.goto(focusUrl.href, { waitUntil: "domcontentloaded" });
        await focusPage.locator('[data-pane-id="primary"] textarea').waitFor();
        await focusPage.locator('[data-pane-id="secondary"] textarea').waitFor();
        // Establish the interaction precondition explicitly after both panes mount.
        await focusPage
          .locator(`[data-pane-id="${initiallyFocused ? "primary" : "secondary"}"] textarea`)
          .click();
        await focusPage
          .locator(`[data-pane-id="${initiallyFocused ? "primary" : "secondary"}"].pane-focused`)
          .waitFor({ timeout: 5_000 });
        const pane = focusPage.locator('[data-pane-id="primary"].workspace-pane-slot');
        await ensureMoreOpen(focusPage, pane);
        await pane
          .getByRole("combobox", { name: "OpenAI Codex context profile" })
          .waitFor({ timeout: 5_000 });
        await verifyContextSelectorFocus(focusPage, pane);
      } catch (error) {
        focusFailures.push(`${initiallyFocused ? "focused" : "unfocused"} pane: ${error.message}`);
      } finally {
        await focusPage.close();
      }
    }
    assert.deepEqual(focusFailures, [], "Native context selector interaction");

    const scenarioShells = {};
    const screenshots = [];
    for (const [index, scenario] of astraVisualScenarios.entries()) {
      await applyAstraScenario(page, scenario);
      await ensureMoreOpen(page);
      await assertAstraVisualState(page, scenario);
      const metrics = await elementMetrics(page, {
        viewport: "html",
        workspace: ".workspace-grid",
        pane: ".workspace-pane-slot",
        agentPane: ".agent-pane",
        header: ".chat-head",
        // Old two-row header (.chat-head-nav → .picker-head-actions) is now a
        // single title bar whose trailing pins group holds the actions.
        headerActions: ".chat-head .title-pins",
        // Old .footer → .footer-right is now the bottom dock → deck.
        dock: ".dock",
        deck: ".dock .deck",
        deckKeys: ".dock .deck .deck-rail",
        // Astra controls + context meter now live in the More panel.
        morePanel: '.deck-pad[aria-label="More"]',
        astraControls: ".astra-control-group",
        contextSelector: 'select[aria-label="OpenAI Codex context profile"]',
        contextMeter: ".ctx-meter",
      });
      assert.equal(metrics.viewport.clientWidth, 320);
      assert.equal(metrics.viewport.scrollWidth, 320);
      // The clockwork case frames the window on both sides; the workspace fills the rest.
      const caseBand = await page.evaluate(
        () =>
          parseFloat(
            getComputedStyle(document.querySelector(".studio-win")).getPropertyValue(
              "--ws-case-band",
            ),
          ) || 0,
      );
      assert.equal(metrics.workspace.left, caseBand);
      assert.equal(metrics.workspace.right, 320 - caseBand);
      assert.equal(metrics.workspace.clientWidth, 320 - 2 * caseBand);
      assertContained(metrics, "workspace", "pane");
      assertContained(metrics, "pane", "agentPane");
      assertContained(metrics, "pane", "header");
      assertContained(metrics, "header", "headerActions");
      assertContained(metrics, "pane", "dock");
      assertContained(metrics, "dock", "deck");
      assertContained(metrics, "deck", "deckKeys");
      assertContained(metrics, "deck", "morePanel");
      assertContained(metrics, "morePanel", "contextMeter");
      if (scenario.controls !== "hidden") {
        assertContained(metrics, "morePanel", "astraControls");
        assertContained(metrics, "astraControls", "contextSelector");
      }
      scenarioShells[scenario.name] = metrics;
      // The pinned New session / Notes / Tasks keys must stay visible and
      // reachable at 320px (labels may collapse to icons).
      for (const [label, pin] of [
        ["New session", page.locator('.title-pins button[aria-label="New session"]')],
        ["Notes", page.locator('.title-pins button[aria-label*="notes" i]')],
        ["Tasks", page.locator('.title-pins button[aria-label^="Tasks"]')],
      ]) {
        assert.equal(await pin.count(), 1, `${label} pin missing`);
        assert.equal(await pin.isVisible(), true, `${label} pin hidden at 320px`);
        // A running agent legitimately disables New session; the "disabled"
        // scenario simulates a run, so full reachability is checked elsewhere.
        if (scenario.controls !== "disabled")
          await assertControlReachable(pin, `320px ${label} pin`);
        else
          assertContained(
            await elementMetrics(page, {
              header: ".chat-head",
              pin: `.title-pins button[aria-label${label === "Tasks" ? '^="Tasks"' : label === "Notes" ? '*="notes" i' : '="New session"'}]`,
            }),
            "header",
            "pin",
          );
      }

      if (screenshot) {
        const name = index === 0 ? "workspace-shell-320.png" : `workspace-${scenario.name}-320.png`;
        const output = resolve(outputDir, name);
        await page.screenshot({ path: output });
        screenshots.push(output);
      }
    }

    const copyEvidence = [];
    const accessibilityEvidence = [];
    const reachabilityEvidence = [];
    await assertClippedControlRejected(page);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(() => {
      const write = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = async (text) => {
        if (window.__delayNextCopy) {
          window.__delayNextCopy = false;
          await new Promise((resolveCopy) => {
            window.__releaseCopy = resolveCopy;
          });
          window.__releaseCopy = null;
        }
        await write(text);
        window.__copiedSource = text;
      };
    });
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 700 : 900 });
      for (const scenario of astraVisualScenarios
        .filter((entry) => entry.controls === "enabled")
        .slice(0, 2)) {
        await applyAstraScenario(page, scenario);
        await ensureMoreOpen(page);
        await assertAstraVisualState(page, scenario);
        await page
          .locator('.astra-control-group select[aria-label="OpenAI Codex context profile"]')
          .hover();
        if (screenshot) {
          const output = resolve(outputDir, `prompt-astra-${scenario.name}-${width}.png`);
          await page.screenshot({ path: output });
          screenshots.push(output);
        }
      }
      await closeMore(page);
      const blocks = page.locator(".ken-prompt-block");
      const copies = blocks.locator(".ken-prompt-copy");
      assert.equal(await copies.count(), 2);
      for (let index = 0; index < 2; index++) {
        const block = blocks.nth(index);
        const copy = block.getByRole("button", { name: "Copy prompt", exact: true });
        await copy.scrollIntoViewIfNeeded();
        const geometry = await copy.evaluate((button) => {
          const save = button.previousElementSibling;
          const a = save.getBoundingClientRect();
          const b = button.getBoundingClientRect();
          return {
            sameRow: a.top === b.top,
            gap: b.left - a.right,
            width: b.width,
            height: b.height,
          };
        });
        assert.ok(geometry.sameRow && geometry.gap === 6);
        assert.ok(geometry.width >= 30 && geometry.height >= 30);
        await copy.evaluate((button) => button.previousElementSibling.focus());
        await page.keyboard.press("Tab");
        assert.equal(await copy.evaluate((button) => button === document.activeElement), true);
        assert.equal(await copy.evaluate((button) => button.matches(":focus-visible")), true);
        if (screenshot) {
          const output = resolve(outputDir, `prompt-focus-${width}-${index}.png`);
          await page.screenshot({ path: output });
          screenshots.push(output);
        }
        if (index === 1) await armDelayedCopy(page);
        await page.keyboard.press(index === 0 ? "Enter" : "Space");
        if (index === 1) await verifyPendingCopyAndRelease(page, blocks, block);
        await copiedStatus(block).waitFor();
        assert.equal(
          // Windows clipboard round-trips LF as CRLF; verify exact API input separately.
          (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n"),
          promptBodies[index],
        );
        assert.equal(await page.evaluate(() => window.__copiedSource), promptBodies[index]);
        copyEvidence.push({
          viewportWidth: width,
          index,
          ...geometry,
          success: await copiedStatus(block).innerText(),
          delayedWrite: index === 1,
        });
      }
      if (screenshot) {
        const output = resolve(outputDir, `prompt-copy-success-${width}.png`);
        await page.screenshot({ path: output });
        screenshots.push(output);
      }
      await page.evaluate(() => {
        window.__fixtureClipboard = navigator.clipboard;
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: () => Promise.reject(new Error("Fixture denied")) },
        });
      });
      // At 320px the floating dock covers the bottom edge: centre the key and
      // prove nothing covers it before pressing, as a person would scroll.
      await assertControlReachable(copies.last(), `${width}px denied Copy prompt`);
      await copies.last().click();
      await page.getByRole("alert").filter({ hasText: "Could not copy prompt" }).waitFor();
      // The Astra context picker lives in the More panel; open it for the contrast sample.
      await ensureMoreOpen(page);
      const contrast = await page.evaluate(() => {
        // color-mix() computes to color(srgb r g b) with 0–1 channels, not rgb().
        const rgb = (value) =>
          value
            .match(/[\d.]+/g)
            .slice(0, 3)
            .map((channel) =>
              value.startsWith("color(srgb") ? Number(channel) * 255 : Number(channel),
            );
        const luminance = (color) =>
          rgb(color)
            .map((value) => {
              const channel = value / 255;
              return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            })
            .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
        return [
          ".ken-prompt-copy",
          ".ken-prompt-error",
          ".ken-prompt-success",
          ".astra-control-group .model-select-text",
        ].map((selector) => {
          const element = document.querySelector(selector);
          const foreground = getComputedStyle(element).color;
          let ancestor = element;
          while (
            ancestor.parentElement &&
            getComputedStyle(ancestor).backgroundColor === "rgba(0, 0, 0, 0)"
          )
            ancestor = ancestor.parentElement;
          const background = getComputedStyle(ancestor).backgroundColor;
          const a = luminance(foreground);
          const b = luminance(background);
          return {
            selector,
            foreground,
            background,
            ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
          };
        });
      });
      for (const sample of contrast)
        assert.ok(
          sample.ratio >= (sample.selector === ".ken-prompt-copy" ? 3 : 4.5),
          JSON.stringify(sample),
        );
      accessibilityEvidence.push({ width, contrast });
      await closeMore(page);
      if (screenshot) {
        const output = resolve(outputDir, `prompt-copy-failure-${width}.png`);
        await page.screenshot({ path: output });
        screenshots.push(output);
      }
      await page.evaluate(() =>
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: window.__fixtureClipboard,
        }),
      );
      await armDelayedCopy(page);
      await copies.last().click();
      await verifyPendingCopyAndRelease(page, blocks, blocks.last());
      await copiedStatus(blocks.last()).waitFor();
      assert.equal(
        (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n"),
        promptBodies[1],
      );
      assert.equal(await page.evaluate(() => window.__copiedSource), promptBodies[1]);
      await page
        .getByRole("alert")
        .filter({ hasText: "Could not copy prompt" })
        .waitFor({ state: "detached" });
      await page.locator(".ken-prompt-body").last().click();
      assert.equal(
        await copies.last().evaluate((button) => button.matches(":focus-visible")),
        false,
      );
      await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
      await copies.last().scrollIntoViewIfNeeded();
      assert.equal(
        await copies.last().evaluate((button) => getComputedStyle(button).transitionDuration),
        "0s",
      );
      if (screenshot) {
        const output = resolve(outputDir, `prompt-forced-colors-${width}.png`);
        await page.screenshot({ path: output });
        screenshots.push(output);
      }
      await page.emulateMedia({ reducedMotion: "no-preference", forcedColors: "none" });
      reachabilityEvidence.push(
        await verifyPromptControls(page, width, "normal", screenshot, outputDir, screenshots),
      );
      const zoom = await setBrowserZoom(page, 2);
      reachabilityEvidence.push({
        ...(await verifyPromptControls(
          page,
          width,
          "browser-zoom-200",
          screenshot,
          outputDir,
          screenshots,
        )),
        zoom,
      });
      await setBrowserZoom(page, 1);
      // CSS zoom is a separate stress test, NOT browser/WebView page zoom.
      await page.evaluate(() => {
        document.documentElement.style.zoom = "2";
      });
      reachabilityEvidence.push(
        await verifyPromptControls(page, width, "css-zoom-200", screenshot, outputDir, screenshots),
      );
      await page.evaluate(() => {
        document.documentElement.style.zoom = "";
      });
    }
    await page.setViewportSize({ width: 320, height: 700 });
    const shell = scenarioShells[astraVisualScenarios[0].name];
    await closeMore(page);
    await page.click('.title-pins button[aria-label*="notes" i]');
    await page.waitForSelector(".notes-tabs-scroll");
    await page.waitForTimeout(300);
    const notes = await elementMetrics(page, {
      viewport: "html",
      modal: ".notes-modal",
      tabsViewport: ".notes-tabs-scroll",
      tabs: ".notes-tabs",
    });
    assert.equal(notes.viewport.clientWidth, 320);
    assert.equal(notes.viewport.scrollWidth, 320);
    assertContained(notes, "viewport", "modal");
    assert.ok(
      notes.tabsViewport.scrollWidth > notes.tabsViewport.clientWidth,
      `Notes tabs should scroll locally: clientWidth=${notes.tabsViewport.clientWidth}, scrollWidth=${notes.tabsViewport.scrollWidth}`,
    );

    if (screenshot) {
      const notesScreenshot = resolve(outputDir, "workspace-notes-tabs-320.png");
      await page.screenshot({ path: notesScreenshot });
      screenshots.push(notesScreenshot);
    }
    assert.deepEqual(
      reachabilityEvidence.flatMap((entry) => entry.failures),
      [],
      JSON.stringify(reachabilityEvidence, null, 2),
    );
    return {
      shell,
      scenarioShells,
      notes,
      copyEvidence,
      accessibilityEvidence,
      reachabilityEvidence,
      clippedControlRejected: true,
      screenshots,
    };
  } finally {
    await context.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runWorkspaceNarrowVisualFixture();
  console.log(`WORKSPACE_NARROW_METRICS=${JSON.stringify(result)}`);
}
