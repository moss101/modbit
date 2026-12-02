/**
 * Packaged-app E2E for M6.6 (docs/10 "Home / Fleet", docs/32): the real
 * Electron app against the real modbit-core, a primary that delegates one
 * subtask to a child agent through the real admission transaction. The
 * parent's details show the phase, the active agent count, the latest
 * evidence and, nested under it, the child; the child is never a primary
 * task; when the child ends its result is on the parent; the app needs no log
 * reading. Every fact rendered comes from a Core event.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeApp } from "./support/close-app.ts";
import { agentRow, openTask, openTaskDetails, queueTask } from "./support/new-task.ts";

/** The primary tasks of the list (a subagent's own row is marked; it is never one of these). */
const primaryRows = (page: Page) => page.locator('[data-testid="agent-row"]:not([data-subagent="true"])');

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const coreBin = process.env.MODBIT_CORE_BIN ?? resolve(appDir, "..", "..", "target", "debug", process.platform === "win32" ? "modbit-core.exe" : "modbit-core");

type Reply = { text?: string; calls?: { name: string; args: unknown }[] };

/** Scripted OpenAI-compatible model with one script per needle: a request
 *  whose body contains a needle is answered from that script (the child's
 *  goal tells its requests from the parent's); the rest from `main`. Each
 *  script is indexed by the number of tool results in the request. */
function scriptedModels(main: Reply[], byNeedle: [string, Reply[]][]): Promise<{ server: Server; url: string }> {
  return new Promise((resolveServer) => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}") as { messages?: { role: string }[] };
        const results = (parsed.messages ?? []).filter((m) => m.role === "tool").length;
        const script = byNeedle.find(([needle]) => body.includes(needle))?.[1] ?? main;
        const reply = script[results] ?? { text: "Nothing further." };
        res.writeHead(200, { "content-type": "text/event-stream" });
        const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        if (reply.text) send({ id: "c", model: "scripted", choices: [{ index: 0, delta: { content: reply.text }, finish_reason: null }] });
        (reply.calls ?? []).forEach((c, i) => send({ id: "c", model: "scripted", choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: `call_${results}_${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }, finish_reason: null }] }));
        send({ id: "c", model: "scripted", choices: [{ index: 0, delta: {}, finish_reason: reply.calls?.length ? "tool_calls" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolveServer({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

/** Close the app; a hosted macOS runner once hung the second instance's
 *  shutdown past the test budget, so the close is bounded and the process
 *  killed when it does not exit. */

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
}

async function launch(dataDir: string, extraEnv: Record<string, string>): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: [join(appDir, "dist", "main", "main.cjs")], env: { ...process.env, MODBIT_DATA_DIR: dataDir, MODBIT_CORE_BIN: coreBin, OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", ...extraEnv } });
  const page = await app.firstWindow();
  app.process().stderr?.on("data", (d: Buffer) => process.stderr.write(`[electron] ${d}`));
  app.process().stdout?.on("data", (d: Buffer) => process.stderr.write(`[electron] ${d}`));
  try {
    await expect(page.getByTestId("core-status")).toContainText("Core connected", { timeout: 60_000 });
  } catch (e) {
    const status = await page.evaluate(() => window.modbit.coreStatus()).catch(() => null);
    throw new Error(`Core did not connect: ${JSON.stringify(status)}; ${(e as Error).message}`);
  }
  return { app, page };
}

test("M6.6: a delegating parent shows its phase, agents and the nested child; the child is never a primary task", async () => {
  const repo = mkdtempSync(join(tmpdir(), "modbit-fleet-repo-"));
  writeFileSync(join(repo, "README.md"), "# fleet\n");
  mkdirSync(join(repo, "src", "a"), { recursive: true });
  writeFileSync(join(repo, "src", "a", ".keep"), "");
  git(repo, "init", "-q", "-b", "main");
  // A completion needs a mandatory check (FIX-03); this test's subject is not verification, so the repository declares a no-op one.
  mkdirSync(join(repo, ".modbit"), { recursive: true });
  writeFileSync(join(repo, ".modbit", "verification.json"), JSON.stringify({ commands: [{ id: "fixture-noop", argv: ["git", "--version"] }] }));

  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@e", "commit", "-q", "-m", "base");
  const parent: Reply[] = [
    { calls: [{ name: "plan.update", args: { outcome: "module a exists", expected_files: ["README.md"], steps: [{ id: "a", title: "module a" }], protected_effects: ["git.merge"] } }] },
    { calls: [{ name: "agent.spawn", args: { idempotency_key: "child-a", objective: "create src/a/a.txt containing alpha", write_scope: ["src/a/"], work_node: "a", max_turns: 6 } }] },
    { calls: [{ name: "agent.wait", args: { idempotency_key: "child-a", timeout_ms: 60000 } }] },
    // A parent cannot complete beside a child with unintegrated changes
    // (PX-119): this fixture discards the child's work, which the person
    // approves on the docked card.
    { calls: [{ name: "git.merge.abort", args: { child: "child-a", discard: true, reason: "the fixture does not integrate" } }] },
    { calls: [{ name: "task.complete", args: { summary: "delegated and collected", self_review: { findings: [] } } }] },
  ];
  const child: Reply[] = [
    { calls: [{ name: "plan.update", args: { outcome: "a.txt exists", expected_files: ["src/a/a.txt"] } }] },
    { calls: [{ name: "change.apply", args: { path: "src/a/a.txt", op: "replace", content: "alpha\n" } }] },
    { calls: [{ name: "task.complete", args: { summary: "created src/a/a.txt", self_review: { findings: [] } } }] },
  ];
  const { server, url } = await scriptedModels(parent, [["Task goal: create src/a/a.txt", child]]);
  const dataDir = mkdtempSync(join(tmpdir(), "modbit-e2e-fleet-agents-"));
  const env = { MODBIT_OPENAI_BASE_URL: url, MODBIT_CAPACITY: "model=4,provider=8" };
  try {
    const { app, page } = await launch(dataDir, env);
    const taskId = await queueTask(page, "Delegate module a", repo);
    const row = agentRow(page, taskId);
    await expect(row).toHaveAttribute("data-state", "Queued");
    await openTaskDetails(page);
    await expect(page.getByTestId("task-agents")).toHaveText("0/0");
    await page.getByTestId("conv-start").click();
    // The parent delegates: phase, agents and the nested child come from
    // AgentNodeCreated / SubagentAdmitted, not from logs.
    // A fast child can end between two reads (main run 46502439135, Linux:
    // the card was counted live, then its goal was gone). Its review then
    // takes the screen, and back in the conversation the child is under the
    // finished count, which stays collapsed until opened. So the one card,
    // its goal and the evidence line (the delegation or the child's
    // completion; a hosted macOS runner saw the latter) are read wherever
    // they are. No action here waits unbounded: the config sets no action
    // timeout.
    const children = page.getByTestId("task-children");
    const finished = page.getByTestId("rail-finished");
    await expect(async () => {
      const review = page.getByTestId("review-close");
      if (await review.isVisible()) await review.click({ timeout: 2_000 });
      if ((await finished.count()) > 0 && (await finished.getAttribute("aria-expanded", { timeout: 1_000 })) === "false") await finished.click({ timeout: 2_000 });
      await expect(children.getByTestId("child-card")).toHaveCount(1, { timeout: 1_000 });
      await expect(children.getByTestId("child-goal")).toHaveText("create src/a/a.txt containing alpha", { timeout: 1_000 });
      await expect(page.getByTestId("task-evidence")).toContainText(/Started a child task in the background: child-a|A child task finished: created src\/a\/a\.txt/, { timeout: 1_000 });
    }).toPass({ timeout: 60_000 });
    // The child is never a primary task of the list.
    await expect(primaryRows(page)).toHaveCount(1);
    // The child ends; the parent asks to discard its work, a protected
    // effect the person approves on the docked card (PX-119).
    // The finished child's review may have taken the screen: back to the conversation.
    await expect(async () => {
      const close = page.getByTestId("review-close");
      if (await close.isVisible()) await close.click();
      await expect(page.getByTestId("approval-run")).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 90_000 });
    await page.getByTestId("approval-run").click();
    // The child's result is the parent's latest evidence, the agent counts
    // settle, and the parent reaches Ready for Review.
    await expect(row).toHaveAttribute("data-state", "ReadyForReview", { timeout: 90_000 });
    const close = page.getByTestId("review-close");
    await expect(close).toBeVisible();
    await close.click();
    await openTaskDetails(page);
    // The latest evidence: the child's completion, or the acceptance gate
    // the run evaluated right after it (run events reach the task, PX-023).
    await expect(page.getByTestId("task-evidence")).toContainText(/A child task finished: created src\/a\/a\.txt|Final check before review: (passed|could not decide|did not pass)/);
    await expect(page.getByTestId("task-agents")).toHaveText("0/2");
    // The child has ended: it is counted under Background tasks, and listed once the count is opened (MWS-09).
    await expect(page.getByTestId("rail-finished")).toHaveAttribute("data-count", "1");
    // Opened here, unless the list is still open from reading a fast child above.
    if ((await page.getByTestId("rail-finished").getAttribute("aria-expanded")) !== "true") await page.getByTestId("rail-finished").click();
    await expect(page.getByTestId("rail-finished")).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("child-state")).toHaveText("ReadyForReview");
    await expect(primaryRows(page)).toHaveCount(1);
    // Restart the app: the list and the details are rebuilt from the Core, children included.
    await closeApp(app);
    const again = await launch(dataDir, env);
    await expect(agentRow(again.page, taskId)).toHaveAttribute("data-state", "ReadyForReview", { timeout: 30_000 });
    await expect(primaryRows(again.page)).toHaveCount(1);
    await openTask(again.page, taskId);
    await openTaskDetails(again.page);
    await again.page.getByTestId("rail-finished").click();
    await expect(again.page.getByTestId("child-card")).toHaveCount(1);
    await closeApp(again.app);
  } finally {
    server.close();
  }
});
