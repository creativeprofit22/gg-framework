import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { kieOk } from "../../media/kie/fake-kie-server.fixtures.js";
import { localDay, recordSpending, spentOnDay } from "../../media/spending-ledger.js";
import {
  CREATE,
  kie,
  kieTool,
  paidRequests,
  settingsFile,
  spendingFile,
  useFakeKie,
  writeRef,
} from "./kie-helpers.fixtures.js";
import { ctx, errorText, valid } from "./test-helpers.fixtures.js";

useFakeKie();

const CREDIT = "/api/v1/chat/credit";
const today = () => localDay(kie.clock.now());
const writeGuard = (guard: unknown) =>
  fs.writeFile(settingsFile(), JSON.stringify({ mediaCostGuard: guard }));
const balanceChecks = () => kie.server.requests.filter((r) => r.path === CREDIT);

describe("generate_image cost guard on kie.ai", () => {
  it("is off by default: the job runs, its credits land in the ledger and no balance is read", async () => {
    const result = await kieTool().execute({ prompt: valid("a lighthouse") }, ctx());
    expect(result).not.toMatchObject({ isError: true });
    expect(kie.server.requests.some((r) => r.path === CREATE)).toBe(true);
    expect(await spentOnDay(today(), { file: spendingFile() })).toBe(5);
    expect(balanceChecks()).toEqual([]);
  });

  it("stops before any upload or submit once today's spending reaches the limit", async () => {
    await writeGuard({ enabled: true, dailyCreditLimit: 400 });
    await recordSpending("earlier", 480, { file: spendingFile(), now: kie.clock.now });
    const ref = await writeRef("ref.png");
    const text = errorText(
      await kieTool().execute({ prompt: valid("restyle"), references: [ref] }, ctx()),
    );
    expect(text).toContain("The cost guard stopped this request:");
    expect(text).toContain("Today's kie.ai spending is 480 credits; the daily limit is 400");
    expect(text).toContain(`\`mediaCostGuard.dailyCreditLimit\` in ${settingsFile()}`);
    expect(text).toContain("No request was sent; nothing was charged.");
    expect(paidRequests()).toEqual([]);
  });

  it("refuses before upload when the live balance is below the minimum", async () => {
    await writeGuard({ enabled: true, minBalance: 100 });
    kie.server.route("GET", CREDIT, [kieOk(90)]);
    const ref = await writeRef("ref.png");
    const text = errorText(
      await kieTool().execute({ prompt: valid("restyle"), references: [ref] }, ctx()),
    );
    expect(text).toContain("The kie.ai balance is 90 credits, below the minimum balance of 100");
    expect(text).toContain("`mediaCostGuard.minBalance`");
    expect(balanceChecks()).toHaveLength(1);
    expect(paidRequests()).toEqual([]);
  });

  it("runs when on and within both limits", async () => {
    await writeGuard({ enabled: true, dailyCreditLimit: 400, minBalance: 100 });
    kie.server.route("GET", CREDIT, [kieOk(500)]);
    const result = await kieTool().execute({ prompt: valid("a lighthouse") }, ctx());
    expect(result).not.toMatchObject({ isError: true });
    expect(await spentOnDay(today(), { file: spendingFile() })).toBe(5);
  });
});
