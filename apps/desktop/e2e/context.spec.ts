/**
 * REQ-PX-060 (QUAL-PX-060): the context ring, the usage summary and the docked
 * usage, limit, offline and policy trays, against a real Core and a scripted
 * OpenAI-compatible model that reports the token counts the test chooses. The
 * Core's accounting, budgets and typed stops are real; only the provider is
 * scripted. No test waits on a clock for a state: a Gate holds the model where
 * a test needs the run to stand still.
 */
import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accessible, closeApp, launch, makeRepo, setContentSize } from "./support/ui-harness.ts";
import { Gate } from "./support/stream-model.ts";
import { createTask, routedModel, sessionOf, startAndOpen, type ModelPart } from "./support/conversation-harness.ts";

const readNotes: ModelPart = { call: { name: "fs.read", args: { path: "notes.txt" } } };
const plan: ModelPart = { call: { name: "plan.update", args: { outcome: "read the notes", expected_files: [] } } };
const complete: ModelPart = { call: { name: "task.complete", args: { summary: "done", self_review: { findings: [] } } } };
const newRepo = () => makeRepo(mkdtempSync(join(tmpdir(), "modbit-ctx-repo-")));

/** The numbers the open breakdown shows: its categories and its total, as the Core counted them. */
async function breakdown(page: Page): Promise<{ total: bigint; sum: bigint; rows: number; sums: string | null; detail: string }> {
  // One synchronous pass over the DOM: the total and the categories must come from the same render. Read apart, a refresh
  // of the tray between the two calls pairs a total with another snapshot's categories (CI, Windows: sum 7861 against total 7747).
  const snap = await page.evaluate(() => {
    const tray = document.querySelector('[data-testid="context-tray"]');
    const cats = [...document.querySelectorAll('[data-testid="context-category"]')];
    return {
      total: tray?.getAttribute("data-total") ?? "0",
      sums: tray?.getAttribute("data-sums") ?? null,
      cats: cats.map((e) => `${e.textContent?.trim().replace(/\s+/g, " ").slice(0, 40)}=${e.getAttribute("data-tokens") ?? "0"}`),
    };
  });
  const tokens = snap.cats.map((c) => c.slice(c.lastIndexOf("=") + 1));
  return {
    total: BigInt(snap.total),
    sum: tokens.reduce((s, t) => s + BigInt(t), 0n),
    rows: tokens.length,
    sums: snap.sums,
    detail: `total ${snap.total}, core says sums=${snap.sums}: ${snap.cats.join("; ")}`,
  };
}

test("PX-060: the ring shows the Core's usage; its tray lists the nine categories that sum to the total; it updates after a turn; the usage summary and the budget caps appear as set", async () => {
  test.setTimeout(240_000);
  const repo = newRepo();
  const reached = new Gate();
  const release = new Gate();
  let held = false;
  const model = await routedModel(
    async (_goal, results): Promise<ModelPart[]> => {
      if (results === 0) return ["Planning.", plan];
      if (results === 1) {
        if (!held) {
          held = true;
          reached.open();
          await release.opened;
        }
        return ["Reading.", readNotes];
      }
      return ["Finished.", complete];
    },
    // The provider reports 40,000 input tokens for the first request and 340,000 after (the model window is 400,000).
    (results) => (results === 0 ? 40_000 : 340_000),
  );
  const dataDir = mkdtempSync(join(tmpdir(), "modbit-e2e-ctx-"));
  const { app, page } = await launch(dataDir, { env: { MODBIT_OPENAI_BASE_URL: model.url } });
  try {
    await setContentSize(app, page, 1280, 800);
    const taskId = await startAndOpen(page, "read the notes", repo);
    const sid = await sessionOf(page);
    await reached.opened;
    // Caps set through the Core appear beside the context numbers.
    await page.evaluate(([s, t]) => window.modbit.setTaskBudgets(s!, t!, { maxCostMinor: "1000", maxWallMs: "3600000" }), [sid, taskId]);

    // The ring is in the composer bar; its tray lists the categories, summing to the total.
    const ring = page.getByTestId("context-ring");
    await expect(ring).toBeVisible();
    await expect(ring).toHaveAttribute("data-total", /^\d+$/, { timeout: 30_000 });
    await ring.click();
    await expect(page.getByTestId("context-tray")).toBeVisible();
    const first = await breakdown(page);
    expect(first.rows, "the Core's nine categories").toBe(9);
    expect(first.sum, `the categories sum to the total: ${first.detail}`).toBe(first.total);
    expect(first.sums).toBe("true");
    expect(first.total).toBeGreaterThan(0n);
    await expect(page.getByTestId("context-source")).toContainText("estimate");
    await expect(page.getByTestId("context-budget").filter({ hasText: "Time cap" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("context-budget").filter({ hasText: "Cost cap" })).toBeVisible();
    // Not near a limit and set to auto: no usage summary.
    await expect(page.getByTestId("usage-summary")).toHaveCount(0);
    await accessible(page, "the context breakdown tray");
    // The person's choice: always show it.
    await page.getByTestId("usage-setting").selectOption("always");
    await expect(page.getByTestId("usage-summary")).toBeVisible();
    await expect(page.getByTestId("usage-cost")).toHaveText(/^(\$\d|not priced)/);
    await page.getByTestId("usage-setting").selectOption("auto");
    await expect(page.getByTestId("usage-summary")).toHaveCount(0);

    // The run goes on; after the turns the Core reports 340,000 of the 400,000-token window: the ring and the tray follow.
    release.open();
    await expect(page.getByTestId("review")).toBeVisible({ timeout: 120_000 });
    await page.keyboard.press("Escape");
    await expect(ring).toHaveAttribute("data-percent", "85", { timeout: 30_000 });
    await expect(ring).toHaveAttribute("data-level", "warn");
    await expect(ring).toHaveAttribute("data-total", "340000");
    await expect(page.getByTestId("context-ring-text")).toHaveText("85%");
    // The conversation was replaced by the review and back, which closed the tray: the ring is a fresh button, and its tray is opened again to read it.
    if ((await ring.getAttribute("aria-expanded")) !== "true") await ring.click();
    await expect(page.getByTestId("context-tray")).toBeVisible();
    const second = await breakdown(page);
    expect(second.total).toBe(340_000n);
    expect(second.sum, second.detail).toBe(second.total);
    expect(second.rows).toBe(9);
    expect(second.total).not.toBe(first.total);
    await expect(page.getByTestId("context-source")).toContainText("provider reported");
    // Near a limit and set to auto: the usage summary shows by itself.
    await expect(page.getByTestId("usage-summary")).toBeVisible();
    await expect(page.getByTestId("usage-setting")).toHaveValue("auto");
    await accessible(page, "the context breakdown near the limit, with the usage summary");
    // The ring is a button: Escape from the tray's own Dismiss closes the tray.
    await page.getByTestId("tray-dismiss").click();
    await expect(page.getByTestId("context-tray")).toHaveCount(0);
    await expect(ring).toHaveAttribute("aria-expanded", "false");
  } finally {
    release.open();
    await closeApp(app);
    model.server.close();
  }
});

test("PX-060: BUDGET_EXHAUSTED docks a limit tray naming what ran out; raising the cap resumes the run with its work kept", async () => {
  test.setTimeout(240_000);
  const repo = newRepo();
  const release = new Gate();
  const model = await routedModel(async (_goal, results): Promise<ModelPart[]> => {
    if (results === 0) {
      await release.opened;
      return ["Planning.", plan];
    }
    if (results === 1) return ["Reading.", readNotes];
    return ["Finished.", complete];
  });
  const dataDir = mkdtempSync(join(tmpdir(), "modbit-e2e-budget-"));
  const { app, page } = await launch(dataDir, { env: { MODBIT_OPENAI_BASE_URL: model.url } });
  try {
    await setContentSize(app, page, 1280, 800);
    // One millisecond of wall clock for the whole task, set before it starts (a run reads its budgets when it begins): the next turn boundary finds it spent.
    const taskId = await createTask(page, "read the notes twice", repo);
    const sid = await sessionOf(page);
    await page.evaluate(([s, t]) => window.modbit.setTaskBudgets(s!, t!, { maxWallMs: "1" }), [sid, taskId]);
    // The new task's conversation is open and not started: Start is in it.
    await page.getByTestId("conv-start").click();
    release.open();
    const tray = page.getByTestId("tray-budget");
    await expect(tray).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId("tray-budget-text")).toContainText("max_wall_ms");
    await expect(page.getByTestId("tray-budget-bar").first()).toContainText("Time cap");
    await accessible(page, "the budget-exhausted tray");
    // A cap that is not a whole number is refused where it is typed.
    await page.getByTestId("tray-budget-wall").fill("ten");
    await page.getByTestId("tray-budget-raise").click();
    await expect(page.getByTestId("tray-budget-note")).toContainText("whole number");
    // Raise it: the Core records the new cap and the run resumes; the tray goes away with its cause.
    await page.getByTestId("tray-budget-wall").fill("3600");
    await page.getByTestId("tray-budget-raise").click();
    await expect(page.getByTestId("review")).toBeVisible({ timeout: 120_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("tray-budget")).toHaveCount(0);
    const acct = await page.evaluate((t) => window.modbit.contextAccounting(t), taskId);
    expect(acct.budgets?.maxWallMs).toBe("3600000");
  } finally {
    release.open();
    await closeApp(app);
    model.server.close();
  }
});

/** A task held at a spent wall-clock cap of 1 ms, standing at the limit tray. The model waits on `release` for its first answer. */
async function exhaustedAtTheTray(env: Record<string, string>, tag: string) {
  const repo = newRepo();
  const release = new Gate();
  const model = await routedModel(async (_goal, results): Promise<ModelPart[]> => {
    if (results === 0) {
      await release.opened;
      return ["Planning.", plan];
    }
    if (results === 1) return ["Reading.", readNotes];
    return ["Finished.", complete];
  });
  const dataDir = mkdtempSync(join(tmpdir(), `modbit-e2e-${tag}-`));
  const { app, page } = await launch(dataDir, { env: { MODBIT_OPENAI_BASE_URL: model.url, ...env } });
  await setContentSize(app, page, 1280, 800);
  const taskId = await createTask(page, "read the notes twice", repo);
  const sid = await sessionOf(page);
  await page.evaluate(([s, t]) => window.modbit.setTaskBudgets(s!, t!, { maxWallMs: "1" }), [sid, taskId]);
  await page.getByTestId("conv-start").click();
  release.open();
  await expect(page.getByTestId("tray-budget")).toBeVisible({ timeout: 120_000 });
  const close = async () => {
    release.open();
    await closeApp(app);
    model.server.close();
  };
  return { app, page, taskId, close };
}

async function capNow(page: Page, taskId: string): Promise<string | undefined> {
  return (await page.evaluate((t) => window.modbit.contextAccounting(t), taskId)).budgets?.maxWallMs;
}

async function killCore(page: Page): Promise<void> {
  const info = await page.evaluate(() => window.modbit.debugCoreInfo());
  process.kill(info!.pid, "SIGKILL");
  // A new Core, not the old one still shown as connected for a moment.
  await expect
    .poll(() => page.evaluate(() => window.modbit.debugCoreInfo()).then((i) => i?.pid ?? 0, () => 0), { timeout: 90_000 })
    .not.toBe(info!.pid);
  await expect(page.getByTestId("core-status")).toContainText("Core connected", { timeout: 90_000 });
}

test("PX-060: a raise above the organisation's ceiling is refused with the Core's typed reason and changes nothing, also after the Core is killed; a raise within it resumes the run", async () => {
  test.setTimeout(300_000);
  const { page, taskId, close } = await exhaustedAtTheTray({ MODBIT_BUDGET_POLICY: "ceiling_wall_ms=3600000" }, "ceiling");
  try {
    const note = page.getByTestId("tray-budget-note");
    await page.getByTestId("tray-budget-wall").fill("7200");
    await page.getByTestId("tray-budget-raise").click();
    await expect(note).toContainText("organisation policy");
    await expect(note).toHaveAttribute("data-outcome", "ceiling");
    await expect(note).toContainText("No approval can lift this");
    await accessible(page, "the limit tray after a refused raise");
    // Nothing was applied and no approval was opened: a ceiling is not approvable.
    expect(await capNow(page, taskId)).toBe("1");
    await expect(page.getByTestId("approval-card")).toHaveCount(0);

    // The refusal is the Core's, on its log: a kill and a restart change neither the cap nor the answer.
    await killCore(page);
    await expect(page.getByTestId("tray-budget")).toBeVisible({ timeout: 90_000 });
    expect(await capNow(page, taskId)).toBe("1");
    await page.getByTestId("tray-budget-wall").fill("7200");
    await page.getByTestId("tray-budget-raise").click();
    await expect(page.getByTestId("tray-budget-note")).toHaveAttribute("data-outcome", "ceiling");
    // Removing the cap altogether is the largest raise there is.
    await page.getByTestId("tray-budget-wall").fill("0");
    await page.getByTestId("tray-budget-raise").click();
    await expect(page.getByTestId("tray-budget-note")).toHaveAttribute("data-outcome", "ceiling");
    expect(await capNow(page, taskId)).toBe("1");

    // Within the ceiling it is the person's to raise, and the run goes on with its work.
    await page.getByTestId("tray-budget-wall").fill("3600");
    await page.getByTestId("tray-budget-raise").click();
    await expect(page.getByTestId("review")).toBeVisible({ timeout: 120_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("tray-budget")).toHaveCount(0);
    expect(await capNow(page, taskId)).toBe("3600000");
  } finally {
    await close();
  }
});

test("PX-060: a raise that policy sends for approval waits in the approval stack with its exact caps, applies once approved and asked again, and survives a Core kill", async () => {
  test.setTimeout(300_000);
  const { page, taskId, close } = await exhaustedAtTheTray({ MODBIT_BUDGET_POLICY: "raise_approval=always" }, "approval");
  try {
    await page.getByTestId("tray-budget-wall").fill("3600");
    await page.getByTestId("tray-budget-raise").click();
    // The Core answered "needs approval": its card docks (and outranks this tray, so the tray's own note is not a thing to wait for).
    // The exact raise is on the approval card, in the stack the person already uses.
    const card = page.getByTestId("approval-card");
    await expect(card).toBeVisible({ timeout: 30_000 });
    expect(await capNow(page, taskId), "the raise is not applied before it is approved").toBe("1");
    await expect(page.getByTestId("approval-tool")).toHaveText("task.budget.raise");
    await expect(page.getByTestId("approval-why")).toContainText("budget raise");
    await page.getByTestId("approval-args-toggle").click();
    await expect(page.getByTestId("approval-args")).toContainText('"wall_ms":3600000');
    await accessible(page, "the budget-raise approval card");
    // The approval stack outranks the limit tray while the raise waits; the card is the one thing asked.
    await expect(page.getByTestId("approval-count")).toContainText("1 pending");
    await expect(page.getByTestId("tray-budget")).toHaveCount(0);

    // The approval is the Core's: it is still there, still unapplied, after a SIGKILL.
    const hash = (await card.getAttribute("data-intent-hash"))!;
    await killCore(page);
    await expect(page.getByTestId("approval-card")).toHaveAttribute("data-intent-hash", hash, { timeout: 90_000 });
    expect(await capNow(page, taskId)).toBe("1");

    // Approved, then asked again: it applies and the run resumes.
    await page.getByTestId("approval-run").click();
    await expect(page.getByTestId("approval-last")).toContainText("Approved", { timeout: 30_000 });
    expect(await capNow(page, taskId), "approving is not applying").toBe("1");
    // The limit tray is back with the person's ask still filled in.
    await expect(page.getByTestId("tray-budget")).toBeVisible();
    await expect(page.getByTestId("tray-budget-wall")).toHaveValue("3600");
    await expect(page.getByTestId("tray-budget-note")).toHaveAttribute("data-outcome", "approval");
    await page.getByTestId("tray-budget-raise").click();
    await expect(page.getByTestId("review")).toBeVisible({ timeout: 120_000 });
    await page.keyboard.press("Escape");
    expect(await capNow(page, taskId)).toBe("3600000");
  } finally {
    await close();
  }
});

test("PX-060: a Core that goes away docks an offline tray while it is gone, keeps the conversation readable, and takes the tray away when it is back", async () => {
  test.setTimeout(240_000);
  const repo = newRepo();
  const model = await routedModel(async (): Promise<ModelPart[]> => ["Hello."]);
  const dataDir = mkdtempSync(join(tmpdir(), "modbit-e2e-offline-"));
  const { app, page } = await launch(dataDir, { env: { MODBIT_OPENAI_BASE_URL: model.url } });
  try {
    await setContentSize(app, page, 1280, 800);
    await startAndOpen(page, "say hello", repo);
    await expect(page.getByTestId("conv-assistant").first()).toBeVisible({ timeout: 60_000 });
    // Record every tray that ever shows: the outage may be shorter than a poll.
    await page.evaluate(() => {
      const w = window as unknown as { __trays: string[] };
      w.__trays = [];
      const note = () => {
        for (const el of document.querySelectorAll("[data-tray-id]")) {
          const id = el.getAttribute("data-tray-id")!;
          if (!w.__trays.includes(id)) w.__trays.push(id);
        }
      };
      new MutationObserver(note).observe(document.body, { childList: true, subtree: true });
    });
    const info = await page.evaluate(() => window.modbit.debugCoreInfo());
    process.kill(info!.pid, "SIGKILL");
    await expect.poll(() => page.evaluate(() => (window as unknown as { __trays: string[] }).__trays.includes("core-offline")), { timeout: 90_000 }).toBe(true);
    await expect(page.getByTestId("core-status")).toContainText("Core connected", { timeout: 90_000 });
    await expect(page.locator('[data-tray-id="core-offline"]')).toHaveCount(0, { timeout: 30_000 });
    // The conversation stayed readable throughout.
    await expect(page.getByTestId("conv-assistant").first()).toBeVisible();
  } finally {
    await closeApp(app);
    model.server.close();
  }
});

test("PX-060: when policy blocks the model the turn fails before any token and a tray names the cause in the Core's words", async () => {
  test.setTimeout(240_000);
  const repo = newRepo();
  const model = await routedModel(async (): Promise<ModelPart[]> => ["This must never be asked."]);
  const dataDir = mkdtempSync(join(tmpdir(), "modbit-e2e-policy-"));
  const { app, page } = await launch(dataDir, { env: { MODBIT_OPENAI_BASE_URL: model.url, MODBIT_MODEL_POLICY: "block=*" } });
  try {
    await setContentSize(app, page, 1280, 800);
    await startAndOpen(page, "ask the blocked model", repo);
    await expect(page.getByTestId("tray-policy-text")).toBeVisible({ timeout: 90_000 });
    await expect(page.getByTestId("tray-policy-text")).toContainText("Your prompt is kept");
    await accessible(page, "the policy-blocked tray");
    expect(model.requests(), "no request reached the model").toBe(0);
  } finally {
    await closeApp(app);
    model.server.close();
  }
});

test("DR-PX-2026-12-02-022: a provider failure shows the failed call's request ids, Modbit's and the provider's, and Copy puts them on the clipboard as one line", async () => {
  test.setTimeout(300_000);
  const repo = newRepo();
  // A provider that fails every request with its own id, recording the id Modbit sent it.
  let sent = "";
  const provider = createServer((req, res) => {
    const id = req.headers["x-modbit-request-id"];
    if (typeof id === "string" && id) sent = id;
    req.resume();
    req.on("end", () => {
      res.writeHead(500, { "content-type": "application/json", "x-request-id": "req-e2e-42" });
      res.end('{"error":{"message":"upstream unavailable"}}');
    });
  });
  await new Promise<void>((r) => provider.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(provider.address() as { port: number }).port}`;
  const { app, page } = await launch(mkdtempSync(join(tmpdir(), "modbit-e2e-request-id-")), { env: { MODBIT_OPENAI_BASE_URL: url } });
  try {
    await setContentSize(app, page, 1280, 800);
    await startAndOpen(page, "fail at the provider", repo);
    await expect(page.getByTestId("conv-failure")).toBeVisible({ timeout: 180_000 });
    expect(sent, "the provider was sent Modbit's request id").not.toBe("");
    // The ids are the Core's: Modbit's is the x-modbit-request-id the provider received, the provider's its own header.
    await expect(page.getByTestId("conv-failure-request-id")).toHaveText(sent);
    await expect(page.getByTestId("conv-failure-provider-request-id")).toHaveText("req-e2e-42");
    await expect(page.getByTestId("conv-failure-evidence")).not.toContainText("request:");
    await accessible(page, "the failure block with its request ids");
    await page.getByTestId("conv-copy-request").click();
    await expect(page.getByText("The request id is copied.")).toBeVisible();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`Modbit request ${sent}; provider request req-e2e-42`);
  } finally {
    await closeApp(app);
    provider.close();
  }
});
