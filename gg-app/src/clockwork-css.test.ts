import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { blocks, selectorsOf } from "./test-support/css-blocks";

const css = readFileSync(new URL("./Clockwork.css", import.meta.url), "utf8");
const main = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");
const DARK = ':root[data-theme="dark"]';
const MATERIALS = [
  "gunmetal",
  "brass",
  "mahogany",
  "enamel",
  "ledger",
  "leather",
  "blued-steel",
  "lamp",
  "gem",
];
const DEPTHS = ["raised", "carved", "pressed"];

describe("Clockwork.css", () => {
  it("is the last stylesheet main.tsx imports", () => {
    const sheets = [...main.matchAll(/^import\s+"(\.\/[^"]+\.css)";/gm)].map((m) => m[1]);
    expect(sheets.at(-1)).toBe("./Clockwork.css");
    expect(sheets.indexOf("./appearance.css")).toBe(sheets.length - 2);
  });

  it("scopes every rule to the dark theme; only @font-face and cw- keyframes are unscoped", () => {
    const top = blocks(css);
    expect(top.length).toBeGreaterThan(0);
    for (const [prelude, body] of top) {
      if (prelude === "@font-face") continue;
      if (prelude.startsWith("@keyframes")) {
        expect(prelude).toMatch(/^@keyframes cw-[\w-]+$/);
        continue;
      }
      const rules = /^@(media|container)\b/.test(prelude)
        ? blocks(body)
        : [[prelude, body] as const];
      expect(rules.length, prelude).toBeGreaterThan(0);
      for (const [selector] of rules) {
        for (const s of selectorsOf(selector)) {
          expect(s.startsWith(DARK) || s.startsWith(`:where(${DARK})`), s).toBe(true);
        }
      }
    }
  });

  it("splits selector lists only on top-level commas", () => {
    expect(
      selectorsOf(`${DARK} .a :is(textarea, input:not([type="x"], [type="y"]), select), .b`),
    ).toEqual([`${DARK} .a :is(textarea, input:not([type="x"], [type="y"]), select)`, ".b"]);
  });

  it("keeps top padding on drawers that hide the rail, so Fix all's box clears the band", () => {
    const rule = blocks(css).find(([prelude]) =>
      selectorsOf(prelude).includes(`:where(${DARK}) .modal.fixes-confirm`),
    );
    expect(rule?.[1]).toMatch(/padding-top:\s*var\(--space-10\)/);
  });

  it("lets the regulator's three selector stops share a narrow row", () => {
    const selector =
      ':root[data-theme="dark"] .settings-manual .motion-regulator-panel .clk-theme-selector-stop';
    const stop =
      blocks(css).find(([prelude]) => prelude.replace(/\s+/g, " ") === selector)?.[1] ?? "";
    expect(stop).toMatch(/flex: 1 1 0;/);
    expect(stop).toMatch(/min-inline-size: 0;/);
  });

  it("drives the escapement and ticker from the motion regulator, and lets stillness win last", () => {
    const top = blocks(css);
    const at = (selector: string): number =>
      top.findIndex(
        ([prelude, rules]) =>
          prelude.replace(/\s+/g, " ") === selector &&
          (selector !== DARK || rules.includes("--regulator-speed")),
      );
    const body = (selector: string): string => top[at(selector)]?.[1] ?? "";
    expect(body(DARK)).toMatch(/--regulator-speed: 1;/);
    expect(body(DARK)).toMatch(/--regulator-ease: var\(--ease-spring\);/);
    expect(body(DARK)).toMatch(
      /--ticker-print-duration: calc\(var\(--dur-row\) \* var\(--regulator-speed\)\);/,
    );
    expect(body(DARK)).toMatch(/--ticker-print-ease: var\(--regulator-ease\);/);
    expect(body(`${DARK}[data-appearance-speed="slow"]`)).toMatch(/--regulator-speed: 1\.6;/);
    expect(body(`${DARK}[data-appearance-speed="fast"]`)).toMatch(/--regulator-speed: 0\.6;/);
    expect(body(`${DARK}[data-appearance-motion="gentle"]`)).toMatch(
      /--regulator-ease: var\(--ease-out\);/,
    );
    expect(body(`${DARK}[data-appearance-motion="still"]`)).toMatch(/--regulator-speed: 0;/);
    const escapement = body(`${DARK} .escapement`);
    expect(escapement).toMatch(
      /--escapement-tick-duration: calc\(var\(--dur-row\) \* var\(--regulator-speed\)\);/,
    );
    expect(escapement).toMatch(/--escapement-tick-ease: var\(--regulator-ease\);/);
    // Nothing later pins the tick back to a fixed duration.
    expect(css.match(/--escapement-tick-duration:/g)).toHaveLength(1);
    const tokens = at(DARK);
    const reduced = top
      .map(([prelude, rules], index) => ({ prelude, rules, index }))
      .filter(({ prelude }) => prelude === "@media (prefers-reduced-motion: reduce)");
    for (const part of [".escapement-hand", ".motion-regulator", ".ticker-line"]) {
      const media = reduced.find(({ rules }) => rules.includes(part));
      expect(media?.index, part).toBeGreaterThan(tokens);
      const focus = top.findIndex(
        ([prelude]) => prelude.includes('[data-motion="off"]') && prelude.includes(part),
      );
      expect(focus, part).toBeGreaterThan(tokens);
    }
  });

  it("stops the mode knob's turn when Settings' Motion is Still", () => {
    const top = blocks(css);
    const at = (selector: string): number => top.findIndex(([prelude]) => prelude === selector);
    const knob = at(`${DARK} .rail-knob`);
    const still = at(`${DARK}[data-appearance-motion="still"] .rail-knob`);
    expect(top[knob]?.[1]).toMatch(/transition: transform var\(--t-fast\);/);
    expect(still).toBeGreaterThan(knob);
    expect(top[still]?.[1]).toMatch(/transition: none;/);
  });

  it("never reaches the light theme", () => {
    expect(css).not.toMatch(/data-theme="light"|data-appearance-theme/);
  });

  it("carries the generated world-core light block at 3000K from 12 o'clock", () => {
    const begin = css.indexOf("/* GENERATED: uimaxxxing world core 1.1.0 — begin */");
    const end = css.indexOf("/* GENERATED: uimaxxxing world core 1.1.0 — end */");
    expect(begin).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(begin);
    const generated = css.slice(begin, end);
    expect(generated).toContain(`${DARK} {`);
    expect(generated).toMatch(/--world-light-azimuth: 0deg;/);
    expect(generated).toMatch(/--world-light-elevation: 62deg;/);
    expect(generated).toMatch(/--world-light-intensity: 0\.5;/);
    expect(generated).toMatch(/--world-light-temperature: 3000;/);
    expect(generated).toMatch(/@media \(forced-colors: active\)/);
  });

  it("defines the depth recipes and none of the removed material recipes", () => {
    for (const name of DEPTHS) {
      expect(css, name).toContain(`${DARK} .cw-${name} {`);
    }
    // WORLDGATE-15 removed the unused painted materials and their grains.
    for (const name of MATERIALS) {
      expect(css, name).not.toMatch(new RegExp(`\\.cw-${name}\\b(?!-)`));
    }
    expect(css).not.toMatch(/--cw-grain-/);
  });

  it("is applied by no component (the dialog shell and Notes logbook wear baked parts)", () => {
    const src = new URL("./", import.meta.url);
    const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) =>
      /\.tsx?$/.test(f),
    );
    const recipe = new RegExp(`\\bcw-(?:${[...MATERIALS, ...DEPTHS].join("|")})\\b`);
    const users = files.filter(
      (f) => !/\.test\.tsx?$/.test(f) && recipe.test(readFileSync(new URL(f, src), "utf8")),
    );
    expect(users.map((f) => f.replace(/\\/g, "/")).sort()).toEqual([]);
  });

  it("dresses dialogs as drawers without outranking each dialog's own sizing", () => {
    const top = blocks(css);
    const rule = (selector: string): string | undefined =>
      top.find(([prelude]) => prelude.replace(/\s+/g, " ") === selector)?.[1];
    const backdrop = rule(`:where(${DARK}) .modal-backdrop`);
    expect(backdrop).toMatch(/align-items: flex-start;/);
    expect(backdrop).toMatch(/padding-block: var\(--cw-case-band\);/);
    expect(rule(`:where(${DARK}) .modal`)).toMatch(
      /animation: cw-drawer-out var\(--dur-strip-in\) var\(--ease-out\) backwards;/,
    );
    const head = rule(`:where(${DARK}) :where(.modal) > .modal-head`);
    expect(head).toMatch(/position: sticky;/);
    expect(head).toMatch(/top: calc\(-1 \* var\(--modal-pad-top, 0px\)\);/);
    expect(rule(`${DARK}::view-transition-old(gg-modal)`)).toMatch(
      /cw-drawer-in var\(--dur-exit\)/,
    );
    const reduced = top.find(([p]) => p === "@media (prefers-reduced-motion: reduce)")?.[1] ?? "";
    expect(reduced).toMatch(/\.modal \{\s*animation-name: fade-in;/);
    expect(reduced).toMatch(/::view-transition-old\(gg-modal\) \{\s*animation-name: fade-out;/);
  });

  it("dresses the drawer with the baked parts only: no paint over or instead of them", () => {
    const top = blocks(css);
    const rule = (selector: string): string | undefined =>
      top.find(([prelude]) => prelude.replace(/\s+/g, " ") === selector)?.[1];
    const modal = readFileSync(new URL("./Modal.tsx", import.meta.url), "utf8");
    const confirm = readFileSync(new URL("./ConfirmModal.tsx", import.meta.url), "utf8");
    // Neither the procedural recipes nor the tiles of the first attempt dress a dialog part.
    expect(css).not.toMatch(/\.modal-close\.cw-brass|\.modal-head\.cw-mahogany/);
    expect(`${modal}\n${confirm}`).not.toMatch(
      /\b(?:cw-(?:mahogany|brass|raised)|clk-(?:mahogany|brass-plate|paper))\b/,
    );
    // The drawer section lays out and inks; it paints nothing.
    const section = css.slice(
      css.indexOf("/* ── Dialogs: drawers"),
      css.indexOf("@keyframes cw-drawer-out"),
    );
    expect(section).not.toMatch(/gradient\(|mix-blend-mode|(?:^|[\s;{])filter:|::after|::before/);
    const face = rule(`${DARK} .modal-close-face`) ?? "";
    expect(face).toMatch(/display: block;/);
    expect(face).toMatch(/position: absolute;/);
    expect(face).toMatch(/pointer-events: none;/);
    // The × is baked into the pull; the icon shows only where forced colours drop the raster.
    expect(rule(`${DARK} .modal-close-face > svg`)).toMatch(/display: none;/);
    const forced = top
      .filter(([prelude]) => prelude === "@media (forced-colors: active)")
      .map(([, body]) => body)
      .join("\n");
    expect(forced).toMatch(/\.modal-close-face > svg \{\s*display: block;/);
    // The pack's reduced-transparency disc has no ×, and its solid key fills must cover the key.
    const reduced = top
      .filter(([prelude]) => prelude === "@media (prefers-reduced-transparency: reduce)")
      .map(([, body]) => body)
      .join("\n");
    expect(reduced).toMatch(/\.modal-close-face > svg \{\s*display: block;/);
    const keysAtRest = `${DARK} .confirm-drawer-page :is(.clk-cancel-key, .clk-new-session-plate)`;
    expect(rule(keysAtRest) ?? "").not.toMatch(/background-clip/);
    const opaque = top
      .filter(([prelude]) => prelude === "@media not (prefers-reduced-transparency: reduce)")
      .map(([, body]) => body)
      .join("\n");
    expect(opaque).toMatch(/background-clip: content-box;/);
    // Studio's hover fill would sit round the round pull.
    expect(rule(`${DARK} .modal-close:hover`)).toMatch(/background: transparent;/);
    expect(rule(`${DARK} .modal-close:focus-visible`)).toMatch(
      /outline: 2px solid var\(--cw-warning\);/,
    );
    const keys = `${DARK} .confirm-drawer-page :is(.clk-cancel-key, .clk-new-session-plate)`;
    expect(rule(keys)).toMatch(/box-shadow: none;/);
    expect(rule(`${keys}:focus-visible`)).toMatch(/outline: 2px solid var\(--cw-warning\);/);
    // AA on the baked wood: the lit brass, not --cw-brass.
    expect(rule(`${DARK} .modal > .modal-head .modal-title`)).toMatch(
      /color: var\(--cw-brass-lit\);/,
    );
    const page = rule(`${DARK} .modal > .confirm-drawer-page`) ?? "";
    for (const token of ["--text", "--text-secondary", "--text-muted", "--text-dim"]) {
      expect(page, token).toMatch(new RegExp(`${token}: var\\(--cw-ink(?:-2)?\\);`));
    }
    expect(page).toMatch(/--ink-rgb: var\(--cw-ink-rgb\);/);
    expect(page).toMatch(/color-scheme: light;/);
    expect(css).toMatch(/--cw-ink: #2a1912;/);
  });

  it("moves code to Recursive Mono but leaves ASCII art on its measured Cascadia cell", () => {
    expect(css).toMatch(/--ascii:\s*"Recursive Mono", "Recursive Mono Box", "Cascadia Code"/);
    // Box drawing comes from Cascadia, scaled to Recursive Mono's 0.6em advance.
    expect(css).toMatch(
      /unicode-range: U\+2300-23FF, U\+2500-25FF, U\+2700-27BF;\s*size-adjust: 102\.4%;/,
    );
    const metrics = readFileSync(new URL("./ascii-metrics.ts", import.meta.url), "utf8");
    expect(metrics).toMatch(/ASCII_FAMILY = '"Cascadia Code"/);
  });

  it("keeps the Done when list styling off the Depends on list", () => {
    const selectors = blocks(css)
      .flatMap(([prelude, body]) => (/^@(media|container)\b/.test(prelude) ? blocks(body) : []))
      .concat(blocks(css))
      .map(([selector]) => selector);
    const listRules = selectors.filter((s) => /\.notes-phase-content\b[^{]*\b(ul|li)\b/.test(s));
    expect(listRules.length).toBeGreaterThan(0);
    for (const selector of listRules) {
      expect(selector, selector).toMatch(/\.notes-phase-content > div > /);
    }
  });

  it("points every font url at a shipped file", () => {
    const urls = [...css.matchAll(/url\("(\.\/assets\/fonts\/[^"]+)"\)/g)].map((m) => m[1]);
    expect(urls.length).toBeGreaterThanOrEqual(5);
    for (const url of urls) expect(existsSync(new URL(url, import.meta.url)), url).toBe(true);
    expect(existsSync(new URL("./assets/fonts/recursive/LICENSE.txt", import.meta.url))).toBe(true);
  });
});

describe("Clockwork.css conversation face (CLOCK-12)", () => {
  const all = blocks(css).flatMap(([prelude, body]) =>
    /^@(media|container)\b/.test(prelude) ? blocks(body) : [[prelude, body] as const],
  );
  const bodiesFor = (pattern: RegExp): string[] =>
    all.filter(([prelude]) => pattern.test(prelude)).map(([, body]) => body);

  it("never hides the stamp row from keyboard or screen readers in the dark world", () => {
    const stampRules = bodiesFor(/\.reply-stamps?\b/);
    expect(stampRules.length).toBeGreaterThan(0);
    for (const body of stampRules) {
      expect(body).not.toMatch(/display:\s*none/);
      expect(body).not.toMatch(/visibility:\s*hidden/);
    }
  });

  it("reveals the stamp row on hover and keyboard focus", () => {
    const reveal = all.find(([prelude]) =>
      selectorsOf(prelude).some((s) => /:focus-within/.test(s) && /\.reply-stamps/.test(s)),
    );
    expect(reveal?.[1]).toMatch(/opacity:\s*1/);
    expect(reveal?.[0]).toMatch(/:hover/);
  });

  it("keeps a gap between the reply bullet and its text", () => {
    const dot = bodiesFor(/\.assistant-dot\s*$/).join("\n");
    expect(dot).toMatch(/margin-inline-end:\s*var\(--space-3\)/);
    expect(dot).toMatch(/flex:\s*none/);
  });

  it("ends the conversation at the dock's top edge instead of running on beneath it", () => {
    // The frame sits inside .conversation-stack, so a child combinator from .studio-main never matches.
    const frame = bodiesFor(/\.studio-main \.transcript-frame\s*$/).join("\n");
    expect(frame).toMatch(/margin-block-end:\s*var\(--dock-h, 0px\)/);
  });

  it("drops the dock height from the jump pills once the frame ends above the dock", () => {
    for (const pill of [/\.transcript-new-pill\b/, /\.transcript-to-bottom\b/]) {
      expect(bodiesFor(pill).join("\n")).toMatch(/bottom:\s*12px/);
    }
  });

  it("keeps the slip fill, inline-code chip and dock frost off the clockwork face", () => {
    const sheet = (name: string): Array<readonly [string, string]> =>
      blocks(readFileSync(new URL(`./${name}`, import.meta.url), "utf8")).flatMap(
        ([prelude, body]) =>
          /^@(media|container|supports)\b/.test(prelude)
            ? blocks(body)
            : [[prelude, body] as const],
      );
    const painting = (name: string, subject: RegExp, paint: RegExp): string[] =>
      sheet(name)
        .filter(
          ([prelude, body]) =>
            paint.test(body) && selectorsOf(prelude).some((s) => subject.test(s)),
        )
        .flatMap(([prelude]) => selectorsOf(prelude).filter((s) => subject.test(s)));
    const BG = /(^|[;{\s])background(-color)?:/;
    for (const name of ["App.css", "LocalForkCarry.css"]) {
      for (const s of painting(name, /^\.user-msg(:where\(|\s*$)/, BG)) {
        expect(s).toMatch(/\.world-clockwork \.clk-order-slip/);
      }
    }
    for (const name of ["App.css", "Studio.css"]) {
      for (const s of painting(name, /^\.markdown :not\(pre\) > code/, BG)) {
        expect(s).toMatch(/:where\(:not\(\.world-clockwork code\)\)/);
      }
    }
    // Upstream 0.159.0 keeps the frost in Deck.css only; any left in Studio.css is checked too.
    const frost = ["Deck.css", "Studio.css"].flatMap((name) =>
      sheet(name).flatMap(([prelude]) =>
        selectorsOf(prelude).filter((s) => /\.dock[^\s]*::(before|after)/.test(s)),
      ),
    );
    expect(frost.length).toBeGreaterThan(0);
    for (const s of frost) expect(s).toMatch(/:where\(:not\(\.world-clockwork \.dock\)\)/);
  });
});

describe("ticker tape layout (CLOCK-9)", () => {
  const carry = readFileSync(new URL("./LocalForkCarry.css", import.meta.url), "utf8");

  it("hides the tape by default and, in a wide dark pane, shows it and hides the pill", () => {
    expect(carry).toMatch(/\n\.livetoolpanel-tape \{\s*display: none;\s*\}/);
    const wide = css.indexOf(
      '@container conversation-pane (min-width: 720px) {\n  :root[data-theme="dark"] .transcript-frame > .livetoolpanel-tape {',
    );
    expect(wide).toBeGreaterThan(-1);
    const block = css.slice(wide, css.indexOf("\n}\n", wide));
    expect(block).toMatch(/\.transcript-frame > \.livetoolpanel-tape \{\s*display: flex;/);
    expect(block).toMatch(/\.liveregion > \.livetoolpanel \{\s*display: none;\s*\}/);
    expect(block).toMatch(/\[data-ticker-rail\] > \.transcript \{\s*margin-inline-end: 116px;/);
  });
});
