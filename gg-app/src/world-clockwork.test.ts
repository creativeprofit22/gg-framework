import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { projectFiles as listProjectFiles } from "./test-support/css-blocks";

const SRC = fileURLToPath(new URL(".", import.meta.url));
const read = (name: string) => readFileSync(join(SRC, name), "utf8");

const projectFiles = () => listProjectFiles(SRC);

describe("clockwork world pack", () => {
  it("loads the installed pack sheets before App.css", () => {
    const sheets = [...read("main.tsx").matchAll(/^import\s+"(\.\/[^"]+\.css)";/gm)].map(
      (m) => m[1],
    );
    const core = sheets.indexOf("./world/clockwork/core.css");
    const tokens = sheets.indexOf("./world/clockwork/tokens.css");
    expect(core).toBeGreaterThanOrEqual(0);
    expect(tokens).toBe(core + 1);
    expect(tokens).toBeLessThan(sheets.indexOf("./App.css"));
  });

  it("puts the case recipe on the workspace window root", () => {
    expect(read("WorkspaceStudioChrome.tsx")).toContain('className="workspace-studio clk-case"');
  });

  it("leaves the pack raster and its custom properties to the pack", () => {
    for (const file of projectFiles()) {
      const text = readFileSync(file, "utf8");
      expect(text, relative(SRC, file)).not.toMatch(/case-frame\.webp/);
      if (file.endsWith(".css")) expect(text, relative(SRC, file)).not.toMatch(/--clk-/);
    }
  });

  it("puts the drawer parts on the dialog drawer and the confirm page only", () => {
    const tokens = read("world/clockwork/tokens.css");
    const owners: Record<string, string[]> = {
      "clk-drawer-rail": ["Clockwork.css", "Modal.tsx"],
      "clk-close-pull": ["Clockwork.css", "Modal.tsx"],
      "clk-drawer-page": ["Clockwork.css", "ConfirmModal.tsx"],
      "clk-cancel-key": ["Clockwork.css", "ConfirmModal.tsx", "SettingsModal.tsx"],
      "clk-new-session-plate": ["Clockwork.css", "ConfirmModal.tsx"],
    };
    const sources = projectFiles().map((file) => [file, readFileSync(file, "utf8")] as const);
    for (const [recipe, owner] of Object.entries(owners)) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      const users = sources.filter(([, text]) => text.includes(recipe));
      expect(users.map(([file]) => relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual(owner);
    }
  });

  it("puts the paper, spine, corner guards, cover border, page edge and tabs on the Notes logbook only", () => {
    const tokens = read("world/clockwork/tokens.css");
    const sources = projectFiles().map((file) => [file, readFileSync(file, "utf8")] as const);
    for (const recipe of [
      "clk-logbook-spine",
      "clk-corner-guard",
      "clk-logbook-cover-border",
      "clk-logbook-page-deckle",
      "clk-logbook-tab",
    ]) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      const users = sources.filter(([, text]) => text.includes(recipe));
      expect(users.map(([file]) => relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual([
        "Clockwork.css",
        "NotesModal.tsx",
      ]);
    }
    // The Settings manual (CLOCK-10) shares the logbook paper.
    const paper = sources.filter(([, text]) => text.includes("clk-paper"));
    expect(paper.map(([file]) => relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual([
      "Clockwork.css",
      "NotesModal.tsx",
      "SettingsModal.tsx",
      "SettingsScreen.tsx",
    ]);
  });

  it("puts the regulator, switch, theme selector stop and brass plate on the Settings manual, and the ticker tape there and on the live tool panel (CLOCK-10, CLOCK-9)", () => {
    const tokens = read("world/clockwork/tokens.css");
    const sources = projectFiles().map((file) => [file, readFileSync(file, "utf8")] as const);
    const owners: Record<string, string[]> = {
      "clk-regulator": ["Clockwork.css", "MotionRegulator.tsx"],
      "clk-switch": ["Clockwork.css", "Studio.css", "settings-ui.tsx"],
      "clk-theme-selector-stop": ["Clockwork.css", "settings-ui.tsx"],
      "clk-brass-plate": ["MotionRegulator.tsx"],
      "clk-ticker-tape": ["Clockwork.css", "LiveToolPanel.tsx", "MotionRegulator.tsx"],
    };
    for (const [recipe, owner] of Object.entries(owners)) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      const used = new RegExp(`${recipe}(?![\\w-])`);
      const users = sources.filter(([, text]) => used.test(text));
      expect(users.map(([file]) => relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual(owner);
    }
  });

  it("lays the logbook paper on the Roadmap and Archive pages and hangs the sheet-06 ribbon on Roadmap chapters and the working gem on chapters and the escapement only", () => {
    const modal = read("NotesModal.tsx");
    for (const panel of ["notes-panel-roadmap", "notes-panel-archive"]) {
      expect(modal).toMatch(
        new RegExp(`id="${panel}"\\s+className="[^"]*clk-paper clk-logbook-page-deckle`),
      );
    }
    const tokens = read("world/clockwork/tokens.css");
    const sources = projectFiles().map((file) => [file, readFileSync(file, "utf8")] as const);
    const owners: Record<string, string[]> = {
      "clk-logbook-ribbon": ["Clockwork.css", "NotesRoadmap.tsx"],
      "clk-gem": ["Clockwork.css", "Escapement.tsx", "NotesStatusBadge.tsx", "StatusSlip.tsx"],
      "clk-escapement-face": ["Clockwork.css", "Escapement.tsx"],
      "clk-escapement-hand": ["Clockwork.css", "Escapement.tsx"],
    };
    for (const [recipe, owner] of Object.entries(owners)) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      const users = sources.filter(([, text]) => new RegExp(`${recipe}\\b`).test(text));
      expect(users.map(([file]) => relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual(owner);
    }
  });

  it("names the four ticker kind stamps in one place, for the tape's lines (CLOCK-9)", () => {
    const tokens = read("world/clockwork/tokens.css");
    const sources = projectFiles().map((file) => [file, readFileSync(file, "utf8")] as const);
    for (const kind of ["read", "edit", "run", "search"]) {
      const recipe = `clk-ticker-kind-${kind}`;
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      const used = new RegExp(`${recipe}(?![\\w-])`);
      const users = sources.filter(([, text]) => used.test(text));
      expect(users.map(([file]) => relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual([
        "ticker-kind.ts",
      ]);
    }
  });

  it("leaves the mahogany tile, and the other sheet-10 parts unused until a component adopts them", () => {
    const tokens = read("world/clockwork/tokens.css");
    // Read each project file once: re-reading per recipe ran past the 5 s test limit.
    const sources = projectFiles().map((file) => [relative(SRC, file), readFileSync(file, "utf8")]);
    for (const recipe of ["clk-name-plate", "clk-medal-tray", "clk-mahogany"]) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      // Whole class names only: "clk-enamel" must not match "clk-enamel-face".
      const used = new RegExp(`${recipe}(?![\\w-])`);
      for (const [name, text] of sources) {
        expect(used.test(text), `${name}: ${recipe}`).toBe(false);
      }
    }
  });

  it("puts the clock, hands, hub, focus plate and index card on the home workbench only (CLOCK-18)", () => {
    const sources = projectFiles().map((file) => [relative(SRC, file), readFileSync(file, "utf8")]);
    for (const [recipe, owner] of [
      ["clk-clock-face", "HomeClock.tsx"],
      ["clk-clock-hand-minute", "HomeClock.tsx"],
      ["clk-clock-hand-hour", "HomeClock.tsx"],
      ["clk-clock-hub", "HomeClock.tsx"],
      ["clk-focus-plate", "HomeClock.tsx"],
      ["clk-index-card", "HomeView.tsx"],
    ] as const) {
      const used = new RegExp(`className[^\\n]*${recipe}(?![\\w-])`);
      const users = sources.filter(([name, text]) => name!.endsWith(".tsx") && used.test(text!));
      expect(
        users.map(([name]) => name),
        recipe,
      ).toEqual([owner]);
    }
  });

  it("uses the 0.41.0 ledger index and mode-selector parts where CLOCKREFINE-4 adopted them", () => {
    const tokens = read("world/clockwork/tokens.css");
    const sources = projectFiles().map(
      (file) => [relative(SRC, file).replace(/\\/g, "/"), readFileSync(file, "utf8")] as const,
    );
    const owners: Record<string, string[]> = {
      "clk-cabinet-label": ["SessionSidebar.tsx"],
      "clk-stop-plate": ["Clockwork.css", "IconRail.tsx"],
      "clk-day-tick": ["SessionSidebar.tsx"],
      "clk-rotary-face": ["Clockwork.css", "IconRail.tsx"],
      "clk-rotary-knob": ["Clockwork.css", "IconRail.tsx"],
      "clk-steel-key": ["Clockwork.css", "IconRail.tsx"],
    };
    for (const [recipe, owner] of Object.entries(owners)) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      const used = new RegExp(`${recipe}(?![\\w-])`);
      expect(
        sources
          .filter(([, text]) => used.test(text))
          .map(([file]) => file)
          .sort(),
        recipe,
      ).toEqual(owner);
    }
  });

  it("uses the unlit stop lamp in the status strip and on the mode stops only", () => {
    const users = projectFiles().filter((file) =>
      /clk-stop-lamp(?![\w-])/.test(readFileSync(file, "utf8")),
    );
    expect(users.map((file) => relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual([
      "Clockwork.css",
      "IconRail.tsx",
      "StatusSlip.tsx",
    ]);
  });

  it("puts the brass rail parts on the pane header only (CLOCK-16)", () => {
    const tokens = read("world/clockwork/tokens.css");
    const sources = projectFiles().map(
      (file) => [relative(SRC, file).replace(/\\/g, "/"), readFileSync(file, "utf8")] as const,
    );
    const owners: Record<string, string[]> = {
      "clk-rail-header": ["AgentPane.tsx", "Clockwork.css"],
      "clk-rail-face": ["AgentPane.tsx", "Clockwork.css"],
      "clk-title-plate": ["AgentPane.tsx", "Clockwork.css", "WorkspaceHeaderActions.tsx"],
      "clk-title-face": ["AgentPane.tsx", "Clockwork.css", "WorkspaceHeaderActions.tsx"],
      "clk-new-lever": ["Clockwork.css", "WorkspaceHeaderActions.tsx"],
      "clk-knob": ["Clockwork.css", "WindowLayoutButton.tsx"],
      "clk-selector": [
        "Clockwork.css",
        "GitShipModal.tsx",
        "ProjectNotes.tsx",
        "WorkspaceHeaderActions.tsx",
      ],
    };
    for (const [recipe, owner] of Object.entries(owners)) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      // Whole class names only: "clk-selector" must not match "clk-selector-plate".
      const used = new RegExp(`${recipe}(?![\\w-])`);
      expect(
        sources
          .filter(([, text]) => used.test(text))
          .map(([file]) => file)
          .sort(),
      ).toEqual(owner);
    }
  });

  it("puts the lamps, ribbon and rail plate on the mode switch and ledger index only (CLOCK-17)", () => {
    const tokens = read("world/clockwork/tokens.css");
    const sources = projectFiles().map(
      (file) => [relative(SRC, file).replace(/\\/g, "/"), readFileSync(file, "utf8")] as const,
    );
    const owners: Record<string, string[]> = {
      "clk-gunmetal-plate": ["Clockwork.css", "IconRail.tsx"],
      "clk-lamp": ["Clockwork.css", "IconRail.tsx", "SessionSidebar.tsx"],
      "clk-ribbon-bookmark": ["Clockwork.css", "SessionSidebar.tsx"],
    };
    for (const [recipe, owner] of Object.entries(owners)) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      const used = new RegExp(`${recipe}(?![\\w-])`);
      expect(
        sources
          .filter(([, text]) => used.test(text))
          .map(([file]) => file)
          .sort(),
      ).toEqual(owner);
    }
  });

  it("puts the gauge face and needle on the context gauge only (CLOCK-15)", () => {
    const tokens = read("world/clockwork/tokens.css");
    const sources = projectFiles().map((file) => [file, readFileSync(file, "utf8")] as const);
    for (const recipe of ["clk-gauge-face", "clk-gauge-needle"]) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      const used = new RegExp(`${recipe}(?![\\w-])`);
      const users = sources.filter(([, text]) => used.test(text));
      expect(users.map(([file]) => relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual([
        "Clockwork.css",
        "PressureGauge.tsx",
      ]);
    }
  });

  it("puts the bar plate, selector plate, field and lever on the dispatch bar only (CLOCK-14)", () => {
    const tokens = read("world/clockwork/tokens.css");
    const sources = projectFiles().map((file) => [file, readFileSync(file, "utf8")] as const);
    // The upstream sheets name the rail and lever only to leave them to the pack in dark.
    const owners: Record<string, string[]> = {
      "clk-dispatch-bar-plate": [
        "AgentPane.tsx",
        "App.css",
        "Clockwork.css",
        "Composer.tsx",
        "Deck.css",
        "Studio.css",
      ],
      "clk-selector-plate": ["Clockwork.css", "DispatchSelector.tsx"],
      "clk-selector-face": ["Clockwork.css", "DispatchSelector.tsx"],
      "clk-dispatch-field": ["AgentPane.tsx", "Clockwork.css", "Composer.tsx"],
      "clk-dispatch-enamel": ["AgentPane.tsx", "App.css", "Clockwork.css", "Composer.tsx"],
      "clk-lever": [
        "AgentPane.tsx",
        "App.css",
        "Clockwork.css",
        "Composer.tsx",
        "Deck.css",
        "Studio.css",
        "WorkspaceShell.css",
      ],
    };
    for (const [recipe, owner] of Object.entries(owners)) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      const used = new RegExp(`${recipe}(?![\\w-])`);
      const users = sources.filter(([, text]) => used.test(text));
      expect(users.map(([file]) => relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual(owner);
    }
  });

  it("puts the enamel, plate rim, file tab and diff marks on code plates only (CLOCK-13)", () => {
    const tokens = read("world/clockwork/tokens.css");
    const sources = projectFiles().map((file) => [file, readFileSync(file, "utf8")] as const);
    for (const recipe of [
      "clk-code-plate-enamel",
      "clk-code-plate-rim",
      "clk-code-tab",
      "clk-diff-mark",
    ]) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      const used = new RegExp(`${recipe}(?![\\w-])`);
      const users = sources.filter(([, text]) => used.test(text));
      // The code plate is the shared CodeBlock (upstream 0.159.0); Markdown draws its fences.
      expect(users.map(([file]) => relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual([
        "Clockwork.css",
        "CodeBlock.tsx",
      ]);
    }
  });

  it("puts the enamel face, dock enamel, order slip, pin and ticker stamps on the conversation only (CLOCK-12)", () => {
    const tokens = read("world/clockwork/tokens.css");
    const sources = projectFiles().map((file) => [file, readFileSync(file, "utf8")] as const);
    // App.css and LocalForkCarry.css name the slip only to keep the bubble fill off it in dark.
    const owners: Record<string, string[]> = {
      "clk-enamel-face": ["AgentPane.tsx", "Clockwork.css"],
      "clk-enamel": ["AgentPane.tsx"],
      // Rows are drawn by the shared TranscriptRow (upstream 0.159.0); the pane owns the face.
      // StatusSlip uses the slip for the status bar's strip and its details; WorkspaceShell sizes it.
      "clk-order-slip": [
        "App.css",
        "Clockwork.css",
        "LocalForkCarry.css",
        "StatusSlip.tsx",
        "TranscriptRow.tsx",
        "WorkspaceShell.css",
      ],
      "clk-order-slip-pin": ["HomeView.tsx", "TranscriptRow.tsx"],
      "clk-ticker-stamp": ["TranscriptRow.tsx"],
    };
    for (const [recipe, owner] of Object.entries(owners)) {
      expect(tokens).toContain(`.world-clockwork .${recipe} {`);
      const used = new RegExp(`${recipe}(?![\\w-])`);
      const users = sources.filter(([, text]) => used.test(text));
      expect(users.map(([file]) => relative(SRC, file).replace(/\\/g, "/")).sort()).toEqual(owner);
    }
  });

  it("paints the conversation face with the baked sheet-08 enamel and lamp layer, not CSS light (CLOCKBAKE-20)", () => {
    const tokens = read("world/clockwork/tokens.css");
    const rule = tokens.match(/\.world-clockwork \.clk-enamel-face \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(
      /background-image:\s*url\('conversation-lamp\.avif'\),\s*url\('conversation-enamel\.avif'\);/,
    );
    expect(rule).toMatch(/background-color:\s*var\(--clk-conversation-enamel\);/);
    expect(rule).not.toMatch(/gradient|smoky-enamel/);
    expect(tokens).not.toMatch(/--clk-enamel-glow/);
    for (const file of projectFiles()) {
      expect(readFileSync(file, "utf8"), relative(SRC, file)).not.toMatch(
        /conversation-(lamp|enamel)\.avif/,
      );
    }
  });

  it("keeps the project's case band equal to the pack's", () => {
    const band = (text: string, name: string) =>
      text.match(new RegExp(`${name}:\\s*(\\d+px);`))?.[1];
    const pack = band(read("world/clockwork/tokens.css"), "--clk-case-band");
    expect(pack).toBeDefined();
    expect(band(read("Clockwork.css"), "--cw-case-band")).toBe(pack);
    expect(band(read("WorkspaceShell.css"), "--ws-case-band")).toBe(pack);
  });

  it("insets the window for the case in the dark theme only", () => {
    const css = read("WorkspaceShell.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) =>
      m[2].includes("--ws-case-band"),
    );
    expect(rules.length).toBeGreaterThanOrEqual(6);
    // The slide-out sidebar is pinned to the window edge, so it needs its own inset.
    expect(rules.some(([, selector]) => /> \.peek-clip\s*$/.test(selector))).toBe(true);
    expect(rules.some(([, selector]) => /> \.peek-clip\[data-rail\]\s*$/.test(selector))).toBe(
      true,
    );
    for (const [, selector] of rules) {
      // Split on commas outside :is(...) only.
      for (const part of selector.split(/,(?![^(]*\))/)) {
        expect(part.trim()).toMatch(/^\.world-clockwork \.studio-win\.workspace-studio\b/);
      }
    }
  });

  it("lifts the rail's last button clear of the bottom corner plate in the dark theme only", () => {
    const css = read("WorkspaceShell.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const rail = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(
      ([, selector]) => selector.trim() === ".world-clockwork .studio-win.workspace-studio .rail",
    );
    // The plate climbs about 75px up the side; the rail's own foot is 12px.
    expect(rail?.[2]).toMatch(/padding-bottom:\s*calc\(var\(--space-6\) \+ 20px\);/);
  });

  it("keeps the right-hand panes' keys clear of the corner gears when macOS keeps the title strip", () => {
    const css = read("WorkspaceShell.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => body.includes("var(--ws-corner-plate)"))
      .map(([, selector]) => selector.replace(/\s+/g, " ").trim());
    const bottom = selectors.filter((s) => s.includes('[data-corner~="bottom"]'));
    const top = selectors.filter((s) => !bottom.includes(s));
    expect(top).toHaveLength(3);
    expect(bottom).toHaveLength(1);
    const root = ".world-clockwork .studio-win.workspace-studio";
    for (const selector of top) {
      expect(selector.startsWith(`${root}:is([data-stripless], [data-layout="open"])`)).toBe(true);
    }
    expect(bottom[0].startsWith(`${root}:is([data-layout="open"], [data-layout="rail"])`)).toBe(
      true,
    );
    // The plate's size is set whether or not the strip is there.
    expect(css).toMatch(
      /\.world-clockwork \.studio-win\.workspace-studio \{\s*--ws-corner-plate:\s*48px;/,
    );
  });
});
