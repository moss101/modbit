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

/**
 * Each figure the open tray and the ring show against the Core's own accounting, read in one pass: every category (name and
 * tokens, in the Core's order), the total and the ring's percent. "ok", or what differed. A refresh between the two reads can
 * pair snapshots, so callers poll it.
 */
async function figuresMatchCore(page: Page, taskId: string): Promise<string> {
  return page.evaluate(async (t) => {
    const a = await window.modbit.contextAccounting(t);
    const shown = [...document.querySelectorAll('[data-testid="context-category"]')].map((e) => `${e.getAttribute("data-category")}=${e.getAttribute("data-tokens")}`);
    const core = a.categories.map((c) => `${c.category}=${c.tokens}`);
    const total = document.querySelector('[data-testid="context-tray"]')?.getAttribute("data-total") ?? "";
    const ring = document.querySelector('[data-testid="context-ring"]')?.getAttribute("data-percent") ?? "";
    const ringCore = a.available && a.windowSource !== "UNKNOWN" && a.windowTokens !== "0" ? String(Math.min(100, Math.round(a.usedBp / 100))) : "";
    const same = shown.join(";") === core.join(";") && total === a.totalTokens && ring === ringCore;
    return same ? "ok" : `shown ${shown.join(";")} total ${total} ring ${ring}; core ${core.join(";")} total ${a.totalTokens} ring ${ringCore}`;
  }, taskId);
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
    // Each category, the total and the ring are the Core's own figures, not only a sum that agrees.
    await expect.poll(() => figuresMatchCore(page, taskId), { timeout: 15_000 }).toBe("ok");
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
    await expect.poll(() => figuresMatchCore(page, taskId), { timeout: 15_000 }).toBe("ok");
    expect(second.total).toBe(340_000n);
    expect(second.sum, second.detail).toBe(second.total);
    expect(second.rows).toBe(9);
    expect(second.total).not.toBe(first.total);
    await expect(page.getByTestId("context-source")).toContainText("provider reported");
    // Near a limit and set to auto: the usage summary shows by itself.
    await expect(page.getByTestId("usage-summary")).toBeVisible();
    await expect(page.getByTestId("usage-setting")).toHaveValue("auto");
    await accessible(page, "the context breakdown near the limit, with the usage summary");
    // The report link opens the context inspector in Task details, beside the conversation at this width.
    const report = page.locator('[data-testid="context-inspector"][open], [data-testid="context-inspector-empty"]');
    await page.getByTestId("context-open-inspector").click();
    await expect(page.getByTestId("task-details")).toHaveAttribute("data-open", "true");
    await expect(report).toBeVisible();
    // Focus moves into the report (its summary, or the empty note), so the keyboard is where the eyes are.
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-testid="context-inspector"], [data-testid="context-inspector-empty"]'))).toBe(true);
    // The ring is a button: Escape from the tray's own Dismiss closes the tray.
    await page.getByTestId("tray-dismiss").click();
    await expect(page.getByTestId("context-tray")).toHaveCount(0);
    await expect(ring).toHaveAttribute("aria-expanded", "false");
    // Where the task area is 800 px or narrower the rail lives under More: the link opens More first.
    await setContentSize(app, page, 1000, 700);
    await ring.click();
    await expect(page.getByTestId("context-tray")).toBeVisible();
    await page.getByTestId("context-open-inspector").click();
    await expect(page.getByTestId("task-more")).toBeVisible();
    await expect(page.getByTestId("task-more")).toHaveAttribute("data-holds-details", "true");
    await expect(report).toBeVisible();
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
    // The staged outcomes, in the budget policy's order: raise, lower cost, the ceiling.
    expect(await page.getByTestId("tray-budget-stage").evaluateAll((els) => els.map((e) => e.getAttribute("data-stage")))).toEqual(["raise", "lower-cost", "ceiling"]);
    await expect(page.getByTestId("tray-budget-stage").last()).toContainText("no approval lifts it");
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

test("PX-060: Continue at lower cost records the router's cost objective in the Core, then raises within the budget policy and resumes; above the ceiling the raise is refused and the cap stays", async () => {
  test.setTimeout(300_000);
  const { page, taskId, close } = await exhaustedAtTheTray({ MODBIT_BUDGET_POLICY: "ceiling_wall_ms=3600000" }, "lowercost");
  try {
    const objective = () => page.evaluate((t) => window.modbit.composerPosture(t).then((p) => p.preference.objective), taskId);
    const before = await objective();
    expect(before).not.toBe("COST");
    // Lower cost alone cannot continue past a spent cap: refused where it is typed, and nothing is recorded.
    await page.getByTestId("tray-budget-lower-cost").click();
    await expect(page.getByTestId("tray-budget-note")).toContainText("room under the cap");
    expect(await objective()).toBe(before);
    // Above the ceiling: the router's lower cost is recorded in the Core, the raise is refused by the policy, the cap is unchanged.
    await page.getByTestId("tray-budget-wall").fill("7200");
    await page.getByTestId("tray-budget-lower-cost").click();
    await expect(page.getByTestId("tray-budget-routing")).toContainText("Lower cost is recorded");
    await expect(page.getByTestId("tray-budget-note")).toHaveAttribute("data-outcome", "ceiling");
    await expect.poll(objective).toBe("COST");
    // The composer's model chip follows the Core's preference: never a stale objective beside the tray.
    await expect(page.getByTestId("model-chip-variant")).toHaveText("Cost");
    expect(await capNow(page, taskId)).toBe("1");
    await accessible(page, "the limit tray after lower cost was refused at the ceiling");
    // Within the ceiling it applies, and the run resumes with its work.
    await page.getByTestId("tray-budget-wall").fill("3600");
    await page.getByTestId("tray-budget-lower-cost").click();
    await expect(page.getByTestId("review")).toBeVisible({ timeout: 120_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("tray-budget")).toHaveCount(0);
    expect(await capNow(page, taskId)).toBe("3600000");
    expect(await objective()).toBe("COST");
  } finally {
    await close();
  }
});

test("PX-060: with the limit tray docked Enter is never a dead key: in the composer it acts or says why and keeps the words, and in a cap field it raises", async () => {
  test.setTimeout(300_000);
  const { page, taskId, close } = await exhaustedAtTheTray({}, "enter");
  try {
    const input = page.getByTestId("composer-input");
    const words = "carry on after the limit";
    await input.fill(words);
    await input.press("Enter");
    // Either the composer took the words (they are in the transcript or the queue) or it said why inline and kept them.
    await expect
      .poll(
        async () => {
          const v = await input.inputValue();
          if (v === words && (await page.getByTestId("composer-error").count()) > 0) return "said why, kept the words";
          if (v === "" && (await page.getByText(words, { exact: true }).count()) > 0) return "took the words";
          return `inert: input "${v}"`;
        },
        { timeout: 30_000 },
      )
      .toMatch(/^(said why|took the words)/);
    // The tray is still there for its own cause, and Enter in its cap field is its primary action.
    await expect(page.getByTestId("tray-budget")).toBeVisible({ timeout: 60_000 });
    await page.getByTestId("tray-budget-wall").fill("3600");
    await page.getByTestId("tray-budget-wall").press("Enter");
    await expect.poll(() => capNow(page, taskId), { timeout: 30_000 }).toBe("3600000");
  } finally {
    await close();
  }
});

test("PX-060: with the network cut the offline tray docks, the transcript stays readable, a turn fails with the Core's cause, and the tray goes when the network is back", async () => {
  test.setTimeout(360_000);
  const repo = newRepo();
  // The first call answers; every later one is held open until the test ends. A text-only answer does not finish a task,
  // so without the hold the run's own next turns could all answer before the cut, and the Core's stall rule would stop it
  // to wait for a person (main CI run 46837560372, packaged macOS). Held, the run's next call is the one the cut drops.
  const held = new Gate();
  const inner = await routedModel(async (): Promise<ModelPart[]> => ["Hello."]);
  // The provider as the network sees it: while cut, every connection is dropped without an answer.
  let cut = false;
  let calls = 0;
  const proxy = createServer((req, res) => {
    if (cut) {
      req.socket.destroy();
      return;
    }
    calls++;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (calls > 1 ? held.opened : Promise.resolve())
        .then(() => fetch(inner.url + (req.url ?? ""), { method: req.method ?? "POST", headers: { "content-type": "application/json" }, body: new Uint8Array(Buffer.concat(chunks)) }))
        .then(async (r) => {
          if (res.destroyed) return;
          res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "text/event-stream" });
          for await (const part of r.body as unknown as AsyncIterable<Uint8Array>) res.write(part);
          res.end();
        })
        .catch(() => {});
    });
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
  const dataDir = mkdtempSync(join(tmpdir(), "modbit-e2e-network-"));
  const { app, page } = await launch(dataDir, { env: { MODBIT_OPENAI_BASE_URL: url } });
  try {
    await setContentSize(app, page, 1280, 800);
    await startAndOpen(page, "say hello", repo);
    await expect(page.getByTestId("conv-assistant").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('[data-tray-id="network-offline"]')).toHaveCount(0);
    // Cut the network: the window's (the operating system's word) and the provider's.
    cut = true;
    proxy.closeAllConnections();
    await page.context().setOffline(true);
    await expect(page.getByTestId("tray-network-offline-text")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("tray-network-offline-text")).toContainText("stay readable");
    await expect(page.getByTestId("conv-assistant").first()).toBeVisible();
    await accessible(page, "the offline tray");
    // The run's call in flight is dropped: the run stops with the Core's provider cause, naming the failed call.
    await expect(page.getByTestId("conv-failure")).toBeVisible({ timeout: 240_000 });
    await expect(page.getByTestId("conv-failure-cause")).toContainText("provider");
    const firstCall = (await page.getByTestId("conv-failure-request-id").textContent()) ?? "";
    expect(firstCall).toMatch(/^[0-9a-f-]+:\d+$/);
    // Once the composer knows the run has ended it offers Resume, and a message starts a turn. (Sent a moment earlier,
    // while the Core's queue still reported the run alive, the message waits in the queue, which says it runs when the
    // task runs again, beside Resume.)
    await expect(page.getByTestId("conv-start")).toHaveText("Resume", { timeout: 30_000 });
    // Sending goes to the Core, which runs here: the message starts a turn, and the call it needs fails with the cause.
    await page.getByTestId("composer-input").fill("say it again");
    await page.getByTestId("composer-input").press("Enter");
    await expect(page.getByTestId("conv-failure-request-id")).not.toHaveText(firstCall, { timeout: 240_000 });
    await expect(page.getByTestId("conv-failure")).toBeVisible();
    await expect(page.getByTestId("conv-failure-cause")).toContainText("provider");
    await expect(page.getByTestId("conv-user").filter({ hasText: "say it again" })).toBeVisible();
    await expect(page.getByTestId("tray-network-offline-text")).toBeVisible();
    await expect(page.getByTestId("conv-assistant").first()).toBeVisible();
    // The network is back: the tray goes by itself.
    cut = false;
    await page.context().setOffline(false);
    await expect(page.locator('[data-tray-id="network-offline"]')).toHaveCount(0, { timeout: 15_000 });
  } finally {
    cut = false;
    await page.context().setOffline(false).catch(() => {});
    await closeApp(app);
    held.open();
    proxy.closeAllConnections();
    proxy.close();
    inner.server.close();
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
