import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { CHANGELOG } from "./changelog";
import { LOCAL_CHANGELOG } from "./local-changelog";
import localReleaseNotes from "./local-release-notes.json";
import {
  LEGACY_WHATS_NEW_STORAGE_KEY,
  WHATS_NEW_STORAGE_KEY,
  availableWhatsNewHeads,
  getWhatsNewStatus,
  markWhatsNewFeedSeen,
} from "./whats-new-status";
import { availableWhatsNewFeeds, limitWhatsNewEntries, type WhatsNewEntry } from "./whats-new";

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length(): number {
    return this.values.size;
  }
  clear(): void {
    this.values.clear();
  }
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
});

describe("What's New feeds", () => {
  it("derives lightweight heads from the exact displayed history heads", () => {
    for (const localPatched of [true, false]) {
      expect(availableWhatsNewHeads(localPatched)).toEqual(
        availableWhatsNewFeeds(localPatched).map(({ id, label, entries }) => ({
          id,
          label,
          head: entries[0]?.id,
        })),
      );
    }
  });
  it("seeds every current head silently on first install", () => {
    const status = getWhatsNewStatus(storage, true);

    expect(status.unreadFeedIds).toEqual([]);
    expect(JSON.parse(storage.getItem(WHATS_NEW_STORAGE_KEY)!)).toEqual({
      local: LOCAL_CHANGELOG[0].id,
      upstream: CHANGELOG[0].version,
    });
  });

  it("migrates the legacy Upstream marker while leaving Local Fork unread", () => {
    storage.setItem(LEGACY_WHATS_NEW_STORAGE_KEY, CHANGELOG[0].version);

    const status = getWhatsNewStatus(storage, true);

    expect(status.unreadFeedIds).toEqual(["local"]);
    expect(JSON.parse(storage.getItem(WHATS_NEW_STORAGE_KEY)!)).toEqual({
      upstream: CHANGELOG[0].version,
    });
  });

  it("detects Local Fork and Upstream unread heads independently", () => {
    storage.setItem(
      WHATS_NEW_STORAGE_KEY,
      JSON.stringify({ local: LOCAL_CHANGELOG[0].id, upstream: CHANGELOG[1].version }),
    );
    expect(getWhatsNewStatus(storage, true).unreadFeedIds).toEqual(["upstream"]);

    storage.setItem(
      WHATS_NEW_STORAGE_KEY,
      JSON.stringify({ local: LOCAL_CHANGELOG[9].id, upstream: CHANGELOG[0].version }),
    );
    expect(getWhatsNewStatus(storage, true).unreadFeedIds).toEqual(["local"]);
  });

  it("marks only the selected feed seen", () => {
    storage.setItem(
      WHATS_NEW_STORAGE_KEY,
      JSON.stringify({ local: LOCAL_CHANGELOG[9].id, upstream: CHANGELOG[1].version }),
    );

    markWhatsNewFeedSeen(storage, true, "local");

    expect(JSON.parse(storage.getItem(WHATS_NEW_STORAGE_KEY)!)).toEqual({
      local: LOCAL_CHANGELOG[0].id,
      upstream: CHANGELOG[1].version,
    });
    expect(getWhatsNewStatus(storage, true).unreadFeedIds).toEqual(["upstream"]);
  });

  it("treats a previously retained entry as unread after a new head is prepended", () => {
    storage.setItem(
      WHATS_NEW_STORAGE_KEY,
      JSON.stringify({ local: LOCAL_CHANGELOG[9].id, upstream: CHANGELOG[0].version }),
    );

    expect(getWhatsNewStatus(storage, true).unreadFeedIds).toContain("local");
  });

  it.each([
    ["malformed", "{"],
    ["oversized", "x".repeat(2049)],
    [
      "unknown keys",
      JSON.stringify({
        local: LOCAL_CHANGELOG[0].id,
        upstream: CHANGELOG[0].version,
        surprise: "open-me",
      }),
    ],
  ])("replaces %s storage without creating surprise unread notes", (_name, raw) => {
    storage.setItem(WHATS_NEW_STORAGE_KEY, raw);

    const status = getWhatsNewStatus(storage, true);

    expect(status.unreadFeedIds).toEqual([]);
    expect(JSON.parse(storage.getItem(WHATS_NEW_STORAGE_KEY)!)).toEqual({
      local: LOCAL_CHANGELOG[0].id,
      upstream: CHANGELOG[0].version,
    });
  });

  it("filters Local Fork from official builds", () => {
    const status = getWhatsNewStatus(storage, false);

    expect(status.feeds.map(({ id }) => id)).toEqual(["upstream"]);
    expect(availableWhatsNewFeeds(false)[0].label).toBe("Upstream");
  });

  it("caps each feed at 50 bullets while preserving entry groups", () => {
    const entries: WhatsNewEntry[] = [
      { id: "new", label: "New", date: "2026-08-23", items: Array(30).fill("new") },
      { id: "old", label: "Old", date: "2026-08-22", items: Array(30).fill("old") },
    ];

    const limited = limitWhatsNewEntries(entries);

    expect(limited.map(({ id }) => id)).toEqual(["new", "old"]);
    expect(limited[0].items).toHaveLength(30);
    expect(limited[1].items).toHaveLength(20);
  });

  it("keeps the latest Local Fork release notes identical to the source contract", () => {
    expect(LOCAL_CHANGELOG[0]).toEqual({
      id: "local-2026-12-27-feature-map-tested-files",
      label: localReleaseNotes.label,
      date: localReleaseNotes.date,
      items: localReleaseNotes.sections.flatMap(({ items }) => items),
    });
  });

  it("preserves the prior shipped Local Fork identities and dates", () => {
    // The long Fix all checks entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[1].id).toBe("local-2026-12-26-fix-all-long-checks-live-preview");
    expect(LOCAL_CHANGELOG[1].date).toBe("2026-12-26");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[1])).digest("hex")).toBe(
      "de59b5c6def21420428aa729469fb7f5a207be068b6bb17778715b131ad772a3",
    );
    // The task stopping entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[2].id).toBe("local-2026-12-25-stop-tasks-fix-all-checks");
    expect(LOCAL_CHANGELOG[2].date).toBe("2026-12-25");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[2])).digest("hex")).toBe(
      "ff05fa7f3d6c468ddea3ffd71097da8e4c763372a531acad4fbbe6dc601b6432",
    );
    // The Azure removal entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[3].id).toBe("local-2026-12-24-azure-removed-saved-models");
    expect(LOCAL_CHANGELOG[3].date).toBe("2026-12-24");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[3])).digest("hex")).toBe(
      "10ca47acb9de522410ea436e959da896ba66504d120dc75d840dffc3767fc61b",
    );
    // The dark workbench entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[4].id).toBe("local-2026-12-23-dark-workbench-status-strip");
    expect(LOCAL_CHANGELOG[4].date).toBe("2026-12-23");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[4])).digest("hex")).toBe(
      "46394cfd060ab2aa2fa4698d9c381dcd182c35381926ec1120b2420860918c03",
    );
    // The 0.163.0 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[5].id).toBe("local-2026-12-21-upstream-01630-claude-56-progress");
    expect(LOCAL_CHANGELOG[5].date).toBe("2026-12-21");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[5])).digest("hex")).toBe(
      "ef2ef9868f45a6932ad71ff54de08b47dd6484c51814397d3e86ec3ff839e710",
    );
    // The 0.159.0 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[6].id).toBe("local-2026-12-20-upstream-01590-tools-onboarding");
    expect(LOCAL_CHANGELOG[6].date).toBe("2026-12-20");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[6])).digest("hex")).toBe(
      "8daeb61e44be26b7b6c9fe8889a324b89600601a1ada35ecd790743d5738a553",
    );
    // The Roadmap removal and Mark done entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[7].id).toBe("local-2026-12-12-roadmap-removal-mark-done");
    expect(LOCAL_CHANGELOG[7].date).toBe("2026-12-12");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[7])).digest("hex")).toBe(
      "fd286eeb9d10e808d523c38d4bf5a1fa473efe36b92de90ea818558b6f267c19",
    );
    // The clockwork and edit gates entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[8].id).toBe("local-2026-12-12-clockwork-edit-gates");
    expect(LOCAL_CHANGELOG[8].date).toBe("2026-12-12");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[8])).digest("hex")).toBe(
      "38c3b37746a9ed625ae1a6769658c6a346f44ee07aedac82623a279c420ac739",
    );
    // The 0.133.0 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[9].id).toBe("local-2026-12-03-upstream-01330-fix-all-panes");
    expect(LOCAL_CHANGELOG[9].date).toBe("2026-12-03");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[9])).digest("hex")).toBe(
      "38b423510262177e6717377cd28c9c7c3ecfd73ffe509cc669bbcfc8d055575b",
    );
    // The 0.130.1 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[10].id).toBe("local-2026-12-02-upstream-01301-feature-map-ship");
    expect(LOCAL_CHANGELOG[10].date).toBe("2026-12-02");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[10])).digest("hex")).toBe(
      "9d57c708af20fb9df1a94e1eb9a6c0c5cb6edf0752177d5470f4f99b2999ced7",
    );
    // The 0.124.0 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[11].id).toBe("local-2026-12-01-upstream-01240-studio-panes");
    expect(LOCAL_CHANGELOG[11].date).toBe("2026-12-01");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[11])).digest("hex")).toBe(
      "3feec6bfc59de62014ab62724149a377b2b0cfce7b8d94da7b48e912568f985a",
    );
    // The kie.ai entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[12].id).toBe("local-2026-11-30-kie-image-generation");
    expect(LOCAL_CHANGELOG[12].date).toBe("2026-11-30");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[12])).digest("hex")).toBe(
      "c2d187eeaf4e562ca5d4ce0d8435ffc1aa877c0c61d411fc6fc113d96807301f",
    );
    // The 0.121.2 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[13].id).toBe("local-2026-11-28-upstream-01212-branch-guard");
    expect(LOCAL_CHANGELOG[13].date).toBe("2026-11-28");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[13])).digest("hex")).toBe(
      "42e28217daf45ae114c5ef708652881e72e621f98ed93230fbf075a971ed673d",
    );
    // The 0.120.0 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[14].id).toBe("local-2026-11-23-upstream-01200-glm-54-browser");
    expect(LOCAL_CHANGELOG[14].date).toBe("2026-11-23");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[14])).digest("hex")).toBe(
      "a88ad516ce0cc36d0f238207bf67361ca688eb4d17f673d82969645146cf6977",
    );
    // The branch switcher entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[15].id).toBe("local-2026-11-22-branch-switcher");
    expect(LOCAL_CHANGELOG[15].date).toBe("2026-11-22");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[15])).digest("hex")).toBe(
      "64573e55143cf6a1e5e561aa7209e19bc6088c6178ea2db69f2d576ebf93fa02",
    );
    // The Supa Drivah entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[16].id).toBe("local-2026-11-18-supa-drivah-built-in");
    expect(LOCAL_CHANGELOG[16].date).toBe("2026-11-18");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[16])).digest("hex")).toBe(
      "d9dd9272fcbf2c96c1aade681aad71ae097d1a3c05e3c1757cae0a8e590cff11",
    );
    // The 0.115.0 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[17].id).toBe(
      "local-2026-11-18-upstream-01150-official-sign-ins-live-preview",
    );
    expect(LOCAL_CHANGELOG[17].date).toBe("2026-11-18");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[17])).digest("hex")).toBe(
      "a7b8446676a19d08c8690a568af9e05f30821c166fbb76d663433058780c407a",
    );
    // The 0.103.1 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[18].id).toBe("local-2026-11-05-upstream-01031-gifs-and-provider-brain");
    expect(LOCAL_CHANGELOG[18].date).toBe("2026-11-05");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[18])).digest("hex")).toBe(
      "a179e9b8a031ffb9fa41b84b98a23e06642b21d962868d0ed9beb603080961cf",
    );
    // The 0.102.1 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[19].id).toBe(
      "local-2026-11-05-upstream-01021-local-models-and-attachments",
    );
    expect(LOCAL_CHANGELOG[19].date).toBe("2026-11-05");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[19])).digest("hex")).toBe(
      "9c6f67c8a793e20844535539cfdbc129238985b18cd659ea39c45b2173b8a015",
    );
    // The 0.100.1 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[20].id).toBe("local-2026-11-03-upstream-01001-chat-terminal");
    expect(LOCAL_CHANGELOG[20].date).toBe("2026-11-03");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[20])).digest("hex")).toBe(
      "9e4d8706b2838028f3703f1f4797fad3f1da3f4ef94db250c3660ff4d53a9590",
    );
    // The 0.99.1 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[21].id).toBe("local-2026-11-01-upstream-0991-snappier-sessions");
    expect(LOCAL_CHANGELOG[21].date).toBe("2026-11-01");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[21])).digest("hex")).toBe(
      "793be4e24780b4c95d1fde00d4b423065ab06bf51403037c157bb633c85cfc53",
    );
    // The 0.97.5 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[22].id).toBe("local-2026-10-29-upstream-0975-gg-world");
    expect(LOCAL_CHANGELOG[22].date).toBe("2026-10-29");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[22])).digest("hex")).toBe(
      "675015c6825d8fa76a5e872ef933bdd14155eeb3469e6f55d5c57343acc7ef42",
    );
    // The 0.96.3 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[23].id).toBe("local-2026-10-25-upstream-0963-pixel-wake-bubble");
    expect(LOCAL_CHANGELOG[23].date).toBe("2026-10-25");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[23])).digest("hex")).toBe(
      "cfbfffc0b424d4650eff09004a49e5ad8204bc19f6ce1b189762b99b317fe5f8",
    );
    // The 0.96.2 entry is frozen exactly as it was written in local-release-notes.json.
    expect(LOCAL_CHANGELOG[24].id).toBe("local-2026-10-25-upstream-0962-one-move-edits");
    expect(LOCAL_CHANGELOG[24].date).toBe("2026-10-25");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[24])).digest("hex")).toBe(
      "5fe29e8a159d2e83c48b7530593a1f4e5558ba78404f31dd0bc75311981524c5",
    );
    // The 0.96.1 entry is frozen exactly as it shipped from local-release-notes.json.
    expect(LOCAL_CHANGELOG[25].id).toBe("local-2026-10-24-upstream-0961-royale-and-pixel-home");
    expect(LOCAL_CHANGELOG[25].date).toBe("2026-10-24");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[25])).digest("hex")).toBe(
      "638552cc6cef9dec77c698cfb539feb682d0069b41bc813f6b8f0064301607a1",
    );
    // The 0.95.0 entry is frozen exactly as it shipped from local-release-notes.json.
    expect(LOCAL_CHANGELOG[26].id).toBe(
      "local-2026-10-21-upstream-0950-trophies-and-steady-logins",
    );
    expect(LOCAL_CHANGELOG[26].date).toBe("2026-10-21");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[26])).digest("hex")).toBe(
      "e7bfa1fb86c4257dd86fce9db82dcc8cc49521897ea5d2827eac0ebd4f2153eb",
    );
    // The 0.94.2 entry is frozen exactly as it shipped from local-release-notes.json.
    expect(LOCAL_CHANGELOG[27].id).toBe(
      "local-2026-10-19-upstream-0942-safe-installs-and-guarded-tools",
    );
    expect(LOCAL_CHANGELOG[27].date).toBe("2026-10-19");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[27])).digest("hex")).toBe(
      "ec70c8255ed05fbbfc11debfbb566527c727c107380d05b3a5baa456e721706b",
    );
    // The 0.93.4 entry is frozen exactly as it shipped from local-release-notes.json.
    expect(LOCAL_CHANGELOG[28].id).toBe(
      "local-2026-10-17-upstream-0934-renames-and-no-surprise-bills",
    );
    expect(LOCAL_CHANGELOG[28].date).toBe("2026-10-17");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[28])).digest("hex")).toBe(
      "c5febf7fef7ca391470cb2b0860856e57dc6b994dc2014b964ff573b5b2cb827",
    );
    // The 2026-10-15 enhancer entry is frozen exactly as it shipped from local-release-notes.json.
    expect(LOCAL_CHANGELOG[29].id).toBe("local-2026-10-15-enhancer-highlights-and-mcp-retry");
    expect(LOCAL_CHANGELOG[29].date).toBe("2026-10-15");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[29])).digest("hex")).toBe(
      "da5807104871c3bcbf87f6e62a6431dfc8adf04e6aa5b2f2dedadc05820aef28",
    );
    // The 0.92.0 fast-models entry is frozen exactly as it shipped from local-release-notes.json.
    expect(LOCAL_CHANGELOG[30].id).toBe("local-2026-10-15-upstream-0920-fast-models");
    expect(LOCAL_CHANGELOG[30].date).toBe("2026-10-15");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[30])).digest("hex")).toBe(
      "9dc2a35068d784e21ffb6a23c1b67b2d0ac760e41f8307d8eb48bdb85cdfece3",
    );
    // The 2026-10-14 review-dock entry is frozen exactly as it shipped from local-release-notes.json.
    expect(LOCAL_CHANGELOG[31].id).toBe("local-2026-10-14-reviews-above-the-deck");
    expect(LOCAL_CHANGELOG[31].date).toBe("2026-10-14");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[31])).digest("hex")).toBe(
      "ceba3df466510baf16844b6d346a20e1dd0d6dce1312806237eb170fa3666147",
    );
    // The 0.91.1 entry is frozen exactly as it shipped from local-release-notes.json.
    expect(LOCAL_CHANGELOG[32].id).toBe("local-2026-10-14-upstream-0911-deck-and-pinned-actions");
    expect(LOCAL_CHANGELOG[32].date).toBe("2026-10-14");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[32])).digest("hex")).toBe(
      "15891e7357fc8b2e33aa8f55bd4f83e513c66a0c8a2f40cfd71b9eed6a95ce02",
    );
    // The 0.88.0 entry is frozen exactly as it shipped from local-release-notes.json.
    expect(LOCAL_CHANGELOG[33].id).toBe(
      "local-2026-10-13-upstream-0880-ken-status-and-medium-claude",
    );
    expect(LOCAL_CHANGELOG[33].date).toBe("2026-10-13");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[33])).digest("hex")).toBe(
      "ae435e749e6337bca0cdb12462d7fb133cb9592ef1cfff5f149f1821f3714670",
    );
    // The 0.87.2 entry is frozen exactly as it shipped from local-release-notes.json.
    expect(LOCAL_CHANGELOG[34].id).toBe("local-2026-10-12-upstream-0872-goals-and-safer-settings");
    expect(LOCAL_CHANGELOG[34].date).toBe("2026-10-12");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[34])).digest("hex")).toBe(
      "8ade993b45d7cf5b909dc96abd318128103d5e57fa2232536c4757951f98cf30",
    );
    // The 0.86.0 entry is frozen exactly as it shipped from local-release-notes.json.
    expect(LOCAL_CHANGELOG[35].id).toBe(
      "local-2026-10-09-upstream-0860-commit-leaner-claude-and-project-health",
    );
    expect(LOCAL_CHANGELOG[35].date).toBe("2026-10-09");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[35])).digest("hex")).toBe(
      "79f8734803f2e0a403776e88c59bc68833addddfe4048841a9acb3bb3caf0f31",
    );
    // The 0.82.2 entry is frozen exactly as it shipped.
    expect(LOCAL_CHANGELOG[36].id).toBe(
      "local-2026-10-06-upstream-0822-clearer-failures-and-leaner-agent",
    );
    expect(LOCAL_CHANGELOG[36].date).toBe("2026-10-06");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[36])).digest("hex")).toBe(
      "6ced204f1ae061838c72dccf09effec2a1b7475407ca5472e943c335909dc0a2",
    );
    expect(LOCAL_CHANGELOG[37].id).toBe(
      "local-2026-10-05-upstream-0821-checklist-and-clearer-errors",
    );
    expect(LOCAL_CHANGELOG[37].date).toBe("2026-10-05");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[37])).digest("hex")).toBe(
      "82dd1cd0df089fd3277769287f55835d754134e9bf12a966b80cd2bbcf4f6be9",
    );
    expect(LOCAL_CHANGELOG[38].id).toBe(
      "local-2026-10-04-upstream-0810-faster-openai-and-multi-file-edits",
    );
    expect(LOCAL_CHANGELOG[38].date).toBe("2026-10-04");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[38])).digest("hex")).toBe(
      "1841db5d2f4d4295b0857da3db6275572919f761b965494ce9524c2b53782fee",
    );
    expect(LOCAL_CHANGELOG[39].id).toBe("local-2026-10-04-upstream-0790-campfire-and-faster-agent");
    expect(LOCAL_CHANGELOG[39].date).toBe("2026-10-04");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[39])).digest("hex")).toBe(
      "0b4ce4b86718420e901bd1cdeea209654aa394b9b2efbd6c93df8542ae7d3eb1",
    );
    expect(LOCAL_CHANGELOG[40].id).toBe(
      "local-2026-10-01-upstream-0750-ken-face-and-home-critters",
    );
    expect(LOCAL_CHANGELOG[40].date).toBe("2026-10-01");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[40])).digest("hex")).toBe(
      "d2d3e7205ec0f4129a8f1e712e88e4f9d784a7f81420e77acea45048db98bf3a",
    );
    expect(LOCAL_CHANGELOG[41].id).toBe("local-2026-10-01-upstream-0740-critters-and-palette");
    expect(LOCAL_CHANGELOG[41].date).toBe("2026-10-01");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[41])).digest("hex")).toBe(
      "a25b34c1b1ce4c8a207980303a5e530d4feed594e32eaf7e215e1aae65af5681",
    );
    expect(LOCAL_CHANGELOG[42].id).toBe("local-2026-09-28-readable-tables-and-slash-menu");
    expect(LOCAL_CHANGELOG[42].date).toBe("2026-09-28");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[42])).digest("hex")).toBe(
      "45bd234d869fedf83f9e1536d8bbcb7846eab4fe8dcf14bc34eeeb72ac1226ae",
    );
    expect(LOCAL_CHANGELOG[43].id).toBe("local-2026-09-28-upstream-0721-motion-and-sonnet-55");
    expect(LOCAL_CHANGELOG[43].date).toBe("2026-09-28");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[43])).digest("hex")).toBe(
      "5ca36b6b9c7477cbb56d63de0e1eac6a96be84889c2e53461ae2d5cbcac049a6",
    );
    expect(LOCAL_CHANGELOG[44].id).toBe(
      "local-2026-09-28-upstream-0720-settings-and-clearer-questions",
    );
    expect(LOCAL_CHANGELOG[44].date).toBe("2026-09-28");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[44])).digest("hex")).toBe(
      "7ee71544b1d581396b70ad90db7e7ac6261baf5c2714f660fddd6cd28d466e1f",
    );
    expect(LOCAL_CHANGELOG[45].id).toBe("local-2026-09-27-upstream-0705-steadier-replies");
    expect(LOCAL_CHANGELOG[45].date).toBe("2026-09-27");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[45])).digest("hex")).toBe(
      "238aba2c5b98202036c7aa6a5ba0954e4ae9125018e28b0780cb7014e46c81fd",
    );
    expect(LOCAL_CHANGELOG[46].id).toBe("local-2026-09-26-steadier-commands-and-questions");
    expect(LOCAL_CHANGELOG[46].date).toBe("2026-09-26");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[46])).digest("hex")).toBe(
      "d9fa7bde02123104caddacd162343f9420cbe35392beb0c6b9065c9298ee9ce8",
    );
    expect(LOCAL_CHANGELOG[47].id).toBe("local-2026-09-23-upstream-0702-gpt6-and-calmer-app");
    expect(LOCAL_CHANGELOG[47].date).toBe("2026-09-23");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[47])).digest("hex")).toBe(
      "6a93d2ca268a384da298dec92393c2ca642ea9d005098defd0ec5b22d363caa7",
    );
    expect(LOCAL_CHANGELOG[48].id).toBe("local-2026-09-22-upstream-0664-status-and-reading");
    expect(LOCAL_CHANGELOG[48].date).toBe("2026-09-22");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[48])).digest("hex")).toBe(
      "f7b1b26a8d2c01c01cbd61ea7ca1347cb695fd396494b11d35ed8687b4e0ef50",
    );
    expect(LOCAL_CHANGELOG[49].id).toBe("local-2026-09-18-upstream-0651-queues-and-discovery");
    expect(LOCAL_CHANGELOG[49].date).toBe("2026-09-18");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[49])).digest("hex")).toBe(
      "00a675339954de960923e087f2bd968e9f6eaeccc018cf617802a42cbb1123ed",
    );
    expect(LOCAL_CHANGELOG[50].id).toBe("local-2026-09-15-upstream-0650-reviewed-commands");
    expect(LOCAL_CHANGELOG[50].date).toBe("2026-09-15");
    expect(createHash("sha256").update(JSON.stringify(LOCAL_CHANGELOG[50])).digest("hex")).toBe(
      "a953bb81124c0be2a98786440c2ca3aedf241ae9bdf56d0f9455c54d3f8b3a0a",
    );
    expect(LOCAL_CHANGELOG[51]).toEqual({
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
    });
    expect(LOCAL_CHANGELOG[52].id).toBe("local-2026-09-09-upstream-0630-images-and-prompts");
    expect(LOCAL_CHANGELOG[52].label).toBe(
      "Upstream 0.63.0, with clearer prompts and image results",
    );
    expect(LOCAL_CHANGELOG[52].date).toBe("2026-09-09");
    expect(LOCAL_CHANGELOG[52].items).toHaveLength(8);
    expect(LOCAL_CHANGELOG[53].id).toBe("local-2026-09-07-upstream-0621-and-roadmap-recovery");
    expect(LOCAL_CHANGELOG[53].label).toBe("Upstream 0.62.1, with steadier Roadmap updates");
    expect(LOCAL_CHANGELOG[53].date).toBe("2026-09-07");
    expect(LOCAL_CHANGELOG[53].items).toHaveLength(5);
    expect(LOCAL_CHANGELOG[54].id).toBe("local-2026-08-29-roadmap-completion-fails-closed");
    expect(LOCAL_CHANGELOG[54].label).toBe("Upstream 0.62.0, still your Local Fork");
    expect(LOCAL_CHANGELOG[54].date).toBe("2026-09-06");
    expect(LOCAL_CHANGELOG[54].items).toHaveLength(14);
  });

  it.each([
    [
      "3fdc4d572e7fa6746e6c77fe3a61413f31f648aa",
      "Less installer busywork. Set up packaging once for a supported desktop app, then let GG Coder prepare and check repeat builds for you.",
    ],
    [
      "366a927e2573ace9f0af6ddcbb7fa3d9b36e0a92",
      "A missing review shouldn’t leave you stuck. `Roadmap` now retries a missing or outdated final review once. Still blocked? The recovery message keeps the details and points you to the next step.",
    ],
  ])("keeps the Local Fork note for commit %s", (_commit, note) => {
    expect(LOCAL_CHANGELOG.flatMap(({ items }) => items)).toContain(note);
  });

  it("keeps shipped Local Fork IDs unique", () => {
    expect(new Set(LOCAL_CHANGELOG.map(({ id }) => id)).size).toBe(LOCAL_CHANGELOG.length);
  });
});
