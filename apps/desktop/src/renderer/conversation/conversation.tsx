/**
 * The conversation surface (REQ-PX-047), the shell's centre region for one
 * task: the Core's transcript projection with the live text of open streams,
 * the plan as a card of steps read from the Core's work graph (REQ-PX-200), a
 * status line that says what runs, for how long and the tokens used, with the
 * stall ladder, pinned-to-bottom scrolling with an
 * "N new messages" pill, three Core-projected densities, folded work groups
 * that never hide something the person must act on, and the failure the Core
 * typed. The composer below it is PX-054..056's (composer/composer.tsx); the
 * inline approval and question cards live here.
 * Nothing in this file holds authority: every effect is a typed preload call.
 */
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, Icon, IconButton, StatusDot, TrayHost, TrayStoreContext, trays as appTrays, useLayer, type TrayStore } from "@modbit/ui";
import { KEY_FOCUS_ATTR } from "../key-focus.ts";
import { LandmarkTaskContext } from "../landmark.ts";
import { DENSITIES, type AgentHeaderView, type Density } from "../../shared/conversation-types.ts";
import type { TerminalViewJson } from "../../preload/preload.ts";
import type { TranscriptRowView } from "../../shared/conversation-types.ts";
import { noticeWanted, type ScreenState as DerivedScreenState } from "../screens.ts";
import { moreMaxHeight } from "./more-fit.ts";
import { DetailsRail } from "./details-rail.tsx";
import { StateLine } from "../shell/state-line.tsx";
import { withCoreFacts, type TaskCard } from "../model.ts";
import { INITIAL_FOLLOW, TIMED_PHASES, elapsedWords, identityOf, messageIds, onDismiss, onJumpToBottom, onMessages, onScroll, pillText, stallLevel, tokenWords, turnStartMs, withDivider, withLiveOnly, withPlanCard, type Follow } from "./model.ts";
import { PlanCard } from "./plan-card.tsx";
import { usePlan } from "./use-plan.ts";
import { ContextRingView, ContextTrayHost, useAccounting } from "../context/ring.tsx";
import { RowView, type RowContext } from "./rows.tsx";
import { loadConversationPrefs, saveConversationPrefs, type ConversationPrefs } from "./prefs.ts";
import { useConversation } from "./use-conversation.ts";
import { Composer } from "../composer/composer.tsx";
import { ApprovalDock } from "../approvals/approval-dock.tsx";
import { ModeProposalDock } from "../approvals/mode-proposal-dock.tsx";
import { RunModeControl, useRunMode } from "../approvals/run-mode.tsx";
import { useCheckpointSurface } from "./use-checkpoint-surface.tsx";
import { useComputerCards } from "../computer/use-computer.ts";
import { callKey } from "../computer/model.ts";
import type { ComputerCardContext } from "../computer/action-card.tsx";
import { failureRefs, requestIdLine } from "./failure-refs.ts";

export interface ConversationProps {
  taskId: string;
  sessionId: string | null;
  connected: boolean;
  card: TaskCard | undefined;
  title: string;
  /** A transcript row to scroll to once it is loaded (a search hit). */
  focusRowId: string | null;
  onResume: (taskId: string) => void;
  onNewTask: () => void;
  /** Opens one of the task's terminals in the apps panel (the background-terminals tray). */
  onOpenTerminal?: ((taskId: string, terminalId: string) => void) | undefined;
  /** Open another task's conversation (a fork opens its child). */
  onOpenTask?: ((taskId: string) => void) | undefined;
  /** A task's name for the approvals of other agents shown above this composer. */
  titleOf?: ((taskId: string) => string) | undefined;
  /** The top bar's last slot, after the pane toggles: More. */
  topEndSlot?: HTMLElement | null | undefined;
  /** The details rail's place beside the conversation (MWS-09); null where the task area has no room for it or it is hidden, and its content is then under More. */
  railSlot?: HTMLElement | null | undefined;
  subtasks?: readonly TaskCard[] | undefined;
  screenState?: DerivedScreenState | null | undefined;
  /** The task's header as the task list read it from the Core (where it runs, its folder, the size of its change). */
  header?: AgentHeaderView | undefined;
  /** The terminals the Core lists for the task. */
  terminals?: readonly TerminalViewJson[] | undefined;
  onTerminalsChanged?: (() => void) | undefined;
  onReview?: (() => void) | undefined;
  onBrowser?: (() => void) | undefined;
  onCancelTask?: (() => void) | undefined;
  /** Asks to cancel a child of this task. */
  onStopChild?: ((taskId: string) => void) | undefined;
  onCustomize?: (() => void) | undefined;
  /**
   * Split view (REQ-PX-204): whether this conversation has the keyboard. With one task it always has; with two, only the
   * focused one, and every keyboard decision (the approval card's keys, approve, deny, steer) is routed to it.
   */
  keyFocus?: boolean | undefined;
  /** The tray store this conversation docks its approval card, queue and context into; the app's one store by default. In split view each task has its own. */
  trayStore?: TrayStore<ReactNode> | undefined;
  /** Also host the app's own trays (limits, undo) above this composer: the focused task does in split view. */
  hostsAppTrays?: boolean | undefined;
  /** Tasks shown beside this one (split view): their approvals dock on their own card, not here as another agent's. */
  shownBeside?: readonly string[] | undefined;
  /** Split view: every landmark inside says whose it is ("Composer: title"), so two tasks' landmarks are told apart. */
  nameLandmarks?: boolean | undefined;
}

const DENSITY_LABEL: Record<Density, string> = { COMPACT: "Compact", BALANCED: "Balanced", DETAILED: "Detailed" };

const findRow = (rows: readonly TranscriptRowView[], id: string, path: string[] = []): string[] | null => {
  for (const r of rows) {
    if (r.rowId === id) return path;
    const inner = findRow(r.children, id, [...path, r.rowId]);
    if (inner) return inner;
  }
  return null;
};

/** The task's native-control tool calls in transcript order (a fold's children included): the cards' numbers. */
function computerCalls(rows: readonly TranscriptRowView[], out: string[]): void {
  for (const r of rows) {
    if (r.facts.type === "tool" && r.facts.toolName.startsWith("computer.")) out.push(callKey(r.facts.toolCallId));
    computerCalls(r.children, out);
  }
}

function collectTurnText(rows: readonly TranscriptRowView[], turnId: string, out: string[]): void {
  for (const r of rows) {
    if (r.kind === "ASSISTANT_MESSAGE" && r.turnId === turnId && r.facts.type === "stream" && r.facts.phase === "COMPLETED") out.push(r.text);
    collectTurnText(r.children, turnId, out);
  }
}

export function Conversation(props: ConversationProps) {
  const { taskId, sessionId, connected, card, title, focusRowId, onResume, onNewTask, onOpenTerminal, onOpenTask, titleOf, topEndSlot, railSlot, subtasks, screenState, header, terminals, onTerminalsChanged, onReview, onBrowser, onCancelTask, onStopChild, onCustomize, keyFocus = true, trayStore, hostsAppTrays = false, shownBeside, nameLandmarks = false } = props;
  const store = trayStore ?? (appTrays as TrayStore<ReactNode>);
  const section = useRef<HTMLElement>(null);
  const [prefs, setPrefs] = useState<ConversationPrefs>(loadConversationPrefs);
  useEffect(() => saveConversationPrefs(prefs), [prefs]);
  const conv = useConversation(taskId, sessionId, prefs.density, connected);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
  const [follow, setFollow] = useState<Follow>(INITIAL_FOLLOW);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [copied, setCopied] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const seen = useRef<Set<string> | null>(null);
  // REQ-PX-057 / 062: the run-mode dialog (also opened from an approval card) and the checkpoint surface.
  const [modeOpen, setModeOpen] = useState(false);
  const ckpt = useCheckpointSurface({ taskId, sessionId, connected, card, onResume, onOpenTask });
  // PX-196: what the Core folded from the task's log stands in for what this window has not seen since it started.
  const detailsCard = useMemo(() => (card && conv.factsTaskId === taskId ? withCoreFacts(card, conv.facts, conv.asOfOffset) : card), [card, conv.facts, conv.factsTaskId, conv.asOfOffset, taskId]);
  const [moreOpen, setMoreOpen] = useState(false);
  // The context tray's report link (REQ-PX-060): Details opens on the rail, and More opens first where the rail lives in it.
  const [inspectorAsk, setInspectorAsk] = useState(0);
  const openInspector = useCallback(() => {
    if (!railSlot) setMoreOpen(true);
    setInspectorAsk((n) => n + 1);
  }, [railSlot]);
  // A layer: Escape closes More and nothing else, before any key scope (a docked card's Skip) sees it.
  useLayer(moreOpen, "task-more", false, () => setMoreOpen(false));
  // A docked approval card stays on top of More (its answers must always be clickable): More ends above it and scrolls inside.
  const moreEl = useRef<HTMLDivElement>(null);
  const cardsWaiting = conv.approvals.length;
  useEffect(() => {
    const el = moreEl.current;
    if (!moreOpen || !el) return;
    const fit = () => {
      const card = section.current?.querySelector<HTMLElement>('.mb-tray[data-tray-id="approvals"]') ?? null;
      const limit = moreMaxHeight(el.getBoundingClientRect(), card ? card.getBoundingClientRect() : null);
      el.style.maxHeight = limit === null ? "" : `${limit}px`;
      el.dataset.bounded = limit === null ? "false" : "true";
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(document.body);
    const host = section.current?.querySelector<HTMLElement>(":scope > .mb-tray-host") ?? null;
    if (host) ro.observe(host);
    return () => ro.disconnect();
  }, [moreOpen, cardsWaiting, railSlot]);
  const runMode = useRunMode(taskId, connected, modeOpen);

  // REQ-PX-200: the plan is the Core's work graph, read again whenever the task's log moves; the accounting feeds the ring and the status line.
  const plan = usePlan(taskId, connected, conv.lastOffset);
  const usage = useAccounting(taskId, connected);

  // The unread divider marks what was new when the conversation was opened; what arrives while it is open is not "unread".
  const body = useMemo(() => withDivider(withLiveOnly(conv.dividerOffset === null ? conv.rows.filter((r) => r.kind !== "UNREAD_DIVIDER") : conv.rows, conv.live), conv.dividerOffset, (n) => `${n} new`), [conv.rows, conv.live, conv.dividerOffset]);
  const latestUser = useMemo(() => [...body].reverse().find((r) => r.kind === "USER_MESSAGE")?.rowId ?? null, [body]);
  // One card says the plan where the graph has steps; the "updated the plan" steps it replaces leave the transcript.
  const graph = plan.graph && plan.graph.steps.length > 0 ? plan.graph : null;
  const placed = useMemo(() => withPlanCard(body, graph !== null), [body, graph]);

  // Follow the tail while pinned; scrolling up freezes it.
  // The view follows the tail when the content grows (a delta, a row, a row measured at its real height) and when the person returns to the tail;
  // a re-render that adds nothing never undoes a scroll the person just made.
  const pinnedRef = useRef(true);
  pinnedRef.current = follow.pinned;
  const inner = useRef<HTMLDivElement>(null);
  const wasPinned = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && follow.pinned && !wasPinned.current) el.scrollTop = el.scrollHeight;
    wasPinned.current = follow.pinned;
  });
  useEffect(() => {
    const content = inner.current;
    const el = scroller.current;
    if (!content || !el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (pinnedRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [conv.loaded]);
  const onScrollEvent = () => {
    const el = scroller.current;
    if (!el) return;
    setFollow((f) => onScroll(f, el.scrollHeight - el.scrollTop - el.clientHeight));
  };

  // New messages that land while scrolled up are counted, once each (a stream is one message from its first piece).
  useEffect(() => {
    if (!conv.loaded) return;
    const ids = messageIds(body);
    if (seen.current === null) {
      seen.current = new Set(ids);
      return;
    }
    const fresh = ids.filter((id) => !seen.current!.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) seen.current.add(id);
    setFollow((f) => onMessages(f, fresh.length));
  }, [body, conv.loaded]);

  // The person has seen the conversation up to the tip while the view follows it (the Core records it; the unread dot clears).
  useEffect(() => {
    if (!conv.loaded || !sessionId || !follow.pinned) return;
    if (BigInt(conv.lastOffset) <= BigInt(conv.readOffset)) return;
    const t = setTimeout(() => {
      if (document.visibilityState === "visible") void window.modbit.markRead(sessionId, taskId, conv.lastOffset).catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [conv.loaded, conv.lastOffset, conv.readOffset, follow.pinned, sessionId, taskId]);

  // A search hit: open the folds around the row, scroll to it and mark it for a moment.
  const focused = useRef<string | null>(null);
  const focusTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    if (!focusRowId || !conv.loaded || focused.current === focusRowId) return;
    const path = findRow(conv.rows, focusRowId);
    if (!path) return;
    focused.current = focusRowId;
    if (path.length > 0) setOpenGroups((g) => new Set([...g, ...path]));
    setFollow((f) => ({ ...f, pinned: false }));
    // The timers belong to this focus, not to this run of the effect: a row that arrives while the task runs re-runs the
    // effect, and a cleanup that cleared them there dropped the scroll and the mark before they happened (PX-104).
    for (const t of focusTimers.current) clearTimeout(t);
    focusTimers.current = [
      setTimeout(() => {
        const el = scroller.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(focusRowId)}"]`);
        el?.scrollIntoView({ block: "center" });
        setHighlight(focusRowId);
      }, 0),
      setTimeout(() => setHighlight(null), 3500),
    ];
  }, [focusRowId, conv.loaded, conv.rows]);
  useEffect(
    () => () => {
      for (const t of focusTimers.current) clearTimeout(t);
    },
    [],
  );

  const toggleGroup = useCallback((rowId: string, open: boolean) => {
    setOpenGroups((g) => {
      if (g.has(rowId) === open) return g;
      const n = new Set(g);
      if (open) n.add(rowId);
      else n.delete(rowId);
      return n;
    });
  }, []);
  const copyTurn = useCallback(
    (turnId: string) => {
      const parts: string[] = [];
      collectTurnText(conv.rows, turnId, parts);
      const text = parts.join("\n\n");
      if (!text) {
        setCopied("Nothing to copy for this turn.");
        return;
      }
      navigator.clipboard
        .writeText(text)
        .then(() => setCopied("Copied the answer."))
        .catch(() => setCopied("Copying is unavailable here."));
    },
    [conv.rows],
  );

  // PX-074: native-control calls are numbered action cards joined from the Core's records.
  const computerIds = useMemo(() => {
    const ids: string[] = [];
    computerCalls(conv.rows, ids);
    return ids;
  }, [conv.rows]);
  const computer = useComputerCards(sessionId, taskId, connected, computerIds.length > 0, `${conv.lastOffset}:${computerIds.length}`);
  const resolveLatch = useCallback(
    async (tid: string): Promise<string> => {
      if (!sessionId) throw new Error("no session");
      const r = await window.modbit.computerResolveLatch(sessionId, tid, "resolved on the action card");
      computer.reload();
      return r.wasLatched ? "Resolved. Nothing runs until the agent opens a new session, looks again and you approve." : "There was no latch to resolve.";
    },
    [sessionId, computer],
  );
  const computerCtx = useMemo<ComputerCardContext | undefined>(
    () => (computerIds.length === 0 ? undefined : { taskId, cards: computer.cards, ordinals: new Map(computerIds.map((id, i) => [id, i + 1])), onResolveLatch: resolveLatch }),
    [taskId, computerIds, computer.cards, resolveLatch],
  );

  const ctx = useMemo<RowContext>(
    () => ({ sessionId, card, live: conv.live, approvals: conv.approvals, openGroups, onToggleGroup: toggleGroup, codeOpen: prefs.codeOpen, onCodeOpen: (open) => setPrefs((p) => ({ ...p, codeOpen: open })), onResume, onCopyTurn: copyTurn, highlightRowId: highlight, latestUserRowId: latestUser, checkpoints: ckpt.context, computer: computerCtx }),
    [sessionId, card, conv.live, conv.approvals, openGroups, toggleGroup, prefs.codeOpen, onResume, copyTurn, highlight, latestUser, ckpt.context, computerCtx],
  );

  const jumpUser = (dir: 1 | -1) => {
    const el = scroller.current;
    if (!el) return;
    const users = [...el.querySelectorAll<HTMLElement>('[data-kind="USER_MESSAGE"]')];
    const here = el.scrollTop + 8;
    const target = dir === 1 ? users.find((u) => u.offsetTop > here + 4) : [...users].reverse().find((u) => u.offsetTop < here - 4);
    if (target) {
      setFollow((f) => ({ ...f, pinned: false }));
      el.scrollTop = target.offsetTop - 4;
    } else if (dir === 1) {
      setFollow(onJumpToBottom());
    }
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      jumpUser(e.key === "ArrowDown" ? 1 : -1);
    }
  };

  const tailFacts = conv.tail?.facts.type === "tail" ? conv.tail.facts : null;
  const streaming = [...conv.live.values()].some((l) => l.phase === "OPEN" && l.text.length > 0);
  const phase = tailFacts?.phase ?? "";
  const tailLabel = phase === "RUNNING" && streaming ? "Responding" : (tailFacts?.label ?? "");
  const failed = conv.taskState === "Failed" || phase === "FAILED" || phase === "NEEDS_ATTENTION";
  // What is wrong and what to do stands above the composer while it holds (docs/39 "Every state names the next action"); a quiet state stays in the accessibility tree.
  const noticeShown = !!screenState && noticeWanted(screenState, failed, conv.approvals.length > 0);
  const lastUserText = useMemo(() => [...conv.rows].reverse().find((r) => r.kind === "USER_MESSAGE")?.text ?? "", [conv.rows]);
  const turnStart = useMemo(() => turnStartMs(conv.rows), [conv.rows]);
  const tokens = usage.economics ? BigInt(usage.economics.inputTokens) + BigInt(usage.economics.outputTokens) : 0n;
  const planCard = graph ? <PlanCard key="plan-card" graph={graph} plan={plan.plan} running={phase === "RUNNING"} needsPerson={conv.approvals.length > 0 || phase === "NEEDS_ATTENTION" || (phase === "WAITING" && card?.waitReason !== "Capacity")} /> : null;

  const ended = !card || card.state === "Completed" || card.state === "Cancelled" || card.state === "Failed";
  // MWS-09: one body, beside the conversation where the task area has room and under More where it has not.
  const rail = (
    <DetailsRail
      taskId={taskId}
      sessionId={sessionId}
      connected={connected}
      card={detailsCard}
      stateWords={card?.state ?? conv.taskState}
      header={header}
      subtasks={subtasks ?? []}
      terminals={terminals ?? []}
      approvals={conv.approvals}
      runMode={runMode}
      accounting={usage.accounting}
      economics={usage.economics}
      checkpoints={ckpt.list}
      checkpointContext={ckpt.context}
      onRunMode={() => setModeOpen(true)}
      onReview={onReview}
      onOpenTask={(id) => onOpenTask?.(id)}
      onOpenTerminal={onOpenTerminal ? (id) => onOpenTerminal(taskId, id) : undefined}
      onStopChild={(id) => onStopChild?.(id)}
      onTerminalsChanged={onTerminalsChanged}
      onCustomize={onCustomize}
      inspectorAsk={inspectorAsk}
    />
  );

  return (
    <TrayStoreContext.Provider value={store}>
    <LandmarkTaskContext.Provider value={nameLandmarks ? title : ""}>
    <section ref={section} className="conv" aria-label={`Conversation: ${title}`} data-testid="conversation" data-task-id={taskId} data-density={prefs.density} data-loaded={conv.loaded} {...{ [KEY_FOCUS_ATTR]: keyFocus }}>
      <span className="mb-sr-only" data-testid="conv-status">
        {card ? `${card.state}${card.waitReason ? `, waiting on ${card.waitReason}` : ""}` : conv.taskState}
      </span>
      {connected && <ContextTrayHost key={taskId} taskId={taskId} accounting={usage.accounting} economics={usage.economics} onOpenInspector={openInspector} />}
      {railSlot && createPortal(rail, railSlot)}
      {topEndSlot &&
        createPortal(
          <>
            <IconButton label="More" icon={<Icon name="ellipsis" />} pressed={moreOpen} aria-haspopup="dialog" onClick={() => setMoreOpen((o) => !o)} data-testid="task-details-toggle" />
            {moreOpen && (
              <div ref={moreEl} className="task-more" role="dialog" aria-label={railSlot ? "More" : "More: task details"} data-testid="task-more" data-task-id={taskId} data-holds-details={!railSlot}>
                <div className="task-controls">
                  <label className="conv-density">
                    <span className="meta">Density</span>
                    <select value={prefs.density} onChange={(e) => setPrefs((p) => ({ ...p, density: e.target.value as Density }))} data-testid="conv-density" aria-label="Conversation density">
                      {DENSITIES.map((d) => (
                        <option key={d} value={d}>
                          {DENSITY_LABEL[d]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {ckpt.head}
                  <span className="conv-spacer" />
                  {!ended && (
                    <Button size="sm" onClick={() => onBrowser?.()} data-testid="task-browser">
                      Browser
                    </Button>
                  )}
                  {!ended && (
                    <Button size="sm" variant="ghost" onClick={() => onCancelTask?.()} data-testid="task-cancel">
                      Cancel task
                    </Button>
                  )}
                </div>
                {/* The controls stand first: what is under them grows as the Core answers, and a control must not move under a click. */}
                {!railSlot && rail}
              </div>
            )}
          </>,
          topEndSlot,
        )}
      <div className="conv-body">
        <div ref={scroller} className="conv-scroll" role="region" aria-label={nameLandmarks ? `Messages: ${title}` : "Messages"} tabIndex={0} onScroll={onScrollEvent} onKeyDown={onKeyDown} data-testid="conv-scroll" data-pinned={follow.pinned} data-row-count={placed.rows.length}>
          <div ref={inner} className="conv-inner">
          {!conv.loaded && !conv.error && (
            <p className="meta conv-empty" role="status" data-testid="conv-loading">
              Loading the conversation…
            </p>
          )}
          {conv.error && !conv.loaded && (
            <p className="conv-empty" role="alert" data-testid="conv-error">
              The conversation could not be read: {conv.error}
            </p>
          )}
          {conv.loaded && body.length === 0 && (
            <p className="meta conv-empty" data-testid="conv-empty">
              Nothing has happened in this task yet.
            </p>
          )}
          {placed.rows.map((r, i) => (
            <Fragment key={identityOf(r)}>
              {placed.cardAt === i && planCard}
              <RowView row={r} ctx={ctx} />
            </Fragment>
          ))}
          {placed.cardAt === placed.rows.length && planCard}
          {failed && <FailureBlock taskId={taskId} card={card} onResume={onResume} promptText={lastUserText} />}
          {conv.tail && <TailStatus phase={phase} label={tailLabel} detail={tailFacts?.detail ?? ""} lastActivityMs={Math.max(conv.lastActivityMs, conv.refreshedAt)} startedMs={turnStart} tokens={tokens} />}
          </div>
        </div>
        {!follow.pinned && (
          <div className="conv-float">
            {follow.unseen > 0 && !follow.dismissed && (
              <div className="conv-pill" data-testid="conv-pill-wrap">
                <button type="button" className="conv-pill-btn" data-testid="conv-pill" onClick={() => setFollow(onJumpToBottom())}>
                  {pillText(follow.unseen)}
                </button>
                <button type="button" className="conv-pill-x" aria-label="Dismiss the new messages notice" data-testid="conv-pill-dismiss" onClick={() => setFollow(onDismiss)}>
                  ×
                </button>
              </div>
            )}
            <Button size="sm" onClick={() => setFollow(onJumpToBottom())} data-testid="conv-to-bottom">
              Scroll to latest
            </Button>
          </div>
        )}
      </div>
      <p className="mb-sr-only" role="status" aria-live="polite" data-testid="conv-live">
        {copied}
      </p>
      {screenState && (
        <div className={noticeShown ? "conv-notice" : "mb-sr-only"} data-testid="task-notice" data-shown={noticeShown} data-kind={screenState.kind}>
          <StateLine state={screenState} testid="task-screen-state" />
        </div>
      )}
      {ckpt.bar}
      <ModeProposalDock sessionId={sessionId} taskId={taskId} connected={connected} />
      <ApprovalDock sessionId={sessionId} taskId={taskId} connected={connected} onChangeMode={() => setModeOpen(true)} titleOf={titleOf ?? ((id) => id.slice(0, 8))} onOpenTask={onOpenTask ?? (() => {})} shownBeside={shownBeside} />
      {ckpt.overlay}
      {/* The app's own trays (limits, undo) dock above the focused task's composer when this task has a store of its own. */}
      {hostsAppTrays && store !== appTrays && <TrayHost store={appTrays as TrayStore<ReactNode>} />}
      {/* The task's tray host: docked directly above the composer, never beside or below it (AFW-H01). */}
      <TrayHost label={nameLandmarks ? `Notices: ${title}` : undefined} />
      <Composer taskId={taskId} sessionId={sessionId} connected={connected} card={card} approvalPending={conv.approvals.length > 0} lastUserText={lastUserText} hasMessages={conv.rows.length > 0} onResume={onResume} onNewTask={onNewTask} onOpenTerminal={onOpenTerminal} onReview={onReview}
        runMode={<RunModeControl sessionId={sessionId} taskId={taskId} state={runMode} open={modeOpen} onOpenChange={setModeOpen} />}
        ring={connected ? <ContextRingView accounting={usage.accounting} /> : null}
      />
    </section>
    </LandmarkTaskContext.Provider>
    </TrayStoreContext.Provider>
  );
}

/** The tail-status line: always says what the agent is doing while it runs, and says more the longer nothing happens (AFW-C03). */
export const TailStatus = memo(function TailStatus({ phase, label, detail, lastActivityMs, startedMs = 0, tokens = 0n }: { phase: string; label: string; detail: string; lastActivityMs: number; /** When the turn began (0 = not known): the line says how long it has been going. */ startedMs?: number | undefined; /** The tokens the Core has counted for the task. */ tokens?: bigint | undefined }) {
  const running = phase === "RUNNING";
  const timed = TIMED_PHASES.has(phase) && startedMs > 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running && !timed) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running, timed, lastActivityMs]);
  const elapsed = timed ? elapsedWords(now - startedMs) : "";
  const used = tokenWords(tokens);
  const idle = running && lastActivityMs > 0 ? Math.max(0, now - lastActivityMs) : 0;
  const s = running ? stallLevel(label, idle) : { level: 0 as const, text: label };
  const dotStatus = phase === "RUNNING" ? "running" : phase === "FAILED" ? "danger" : phase === "NEEDS_ATTENTION" || phase === "WAITING" ? "warn" : phase === "COMPLETED" || phase === "READY_FOR_REVIEW" ? "ok" : "idle";
  return (
    <div className="conv-tail" data-testid="conv-tail" data-phase={phase} data-stall={s.level}>
      {/* What is running is announced when it changes; the clock beside it ticks outside the live region, so it is never read out every second. */}
      <span className="conv-tail-say" role="status" aria-live="polite">
        <StatusDot status={dotStatus} label={label} />
        <span className={running ? "mb-shimmer conv-tail-text" : "conv-tail-text"} data-testid="conv-tail-text">
          {s.text}
        </span>
        {detail && <span className="meta">{detail.replace(/_/g, " ").toLowerCase()}</span>}
      </span>
      {(elapsed || used) && (
        <span className="conv-tail-meta" data-testid="conv-tail-meta">
          {elapsed && (
            <span data-testid="conv-tail-elapsed">
              <span className="mb-sr-only">for </span>
              {elapsed}
            </span>
          )}
          {elapsed && used ? " · " : ""}
          {used && <span data-testid="conv-tail-tokens">{used}</span>}
        </span>
      )}
    </div>
  );
});

/** A failed run in the Core's typed words: what happened, what only the person can do, how the system recovers, and a retry when the Core says it can. */
export function FailureBlock({ taskId, card, onResume, promptText }: { taskId: string; card: TaskCard | undefined; onResume: (taskId: string) => void; promptText: string }) {
  const [status, setStatus] = useState<{ failureClass: string; failureCode: string; attentionReason: string; userAction: string; recoveryPath: string; retryable: boolean; evidenceRefs: string[]; lastOffset: string } | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (card?.diagnostic) return;
    let live = true;
    window.modbit
      .taskStatus(taskId)
      .then((s) => live && setStatus(s))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [taskId, card?.diagnostic, card?.state]);
  const d = card?.diagnostic
    ? { failureClass: card.diagnostic.class, failureCode: card.diagnostic.code, attentionReason: card.diagnostic.detail, userAction: card.diagnostic.userAction, recoveryPath: card.diagnostic.recoveryPath, retryable: card.diagnostic.retryable, evidenceRefs: card.diagnostic.evidenceRefs, lastOffset: card.lastOffset }
    : status;
  // The failed call's request ids (DR-PX-2026-12-02-022) have their own line and Copy; the rest stay evidence.
  const refs = failureRefs(d?.evidenceRefs ?? []);
  const requestLine = requestIdLine(refs);
  const evidence = refs.other.join(", ") || (d ? `offset ${d.lastOffset}` : "");
  const words = (x: string) => x.replace(/_/g, " ").toLowerCase();
  return (
    <div className="conv-failure" role="alert" data-testid="conv-failure" aria-label="The task needs attention">
      <p>
        <StatusDot status="danger" label="Problem" showLabel /> <strong>{d?.attentionReason || "The run stopped and needs attention."}</strong>
      </p>
      {d && (d.failureClass || d.failureCode) && (
        <p className="meta" data-testid="conv-failure-cause">
          Cause: {words(d.failureClass)}
          {d.failureCode ? ` (${words(d.failureCode)})` : ""}
        </p>
      )}
      {d?.userAction && (
        <p data-testid="conv-failure-next">
          <strong>What you can do:</strong> {d.userAction}
        </p>
      )}
      {d?.recoveryPath && <p className="meta">How Modbit recovers: {d.recoveryPath}</p>}
      {evidence && (
        <p className="meta" data-testid="conv-failure-evidence">
          Evidence: {evidence}
        </p>
      )}
      {requestLine && (
        <p className="meta" data-testid="conv-failure-request">
          Request id: {refs.request && <code data-testid="conv-failure-request-id">{refs.request}</code>}
          {refs.providerRequest && (
            <>
              {refs.request ? "; the provider's " : "the provider's "}
              <code data-testid="conv-failure-provider-request-id">{refs.providerRequest}</code>
            </>
          )}{" "}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              navigator.clipboard
                .writeText(requestLine)
                .then(() => setNote("The request id is copied."))
                .catch(() => setNote("Copying is unavailable here."));
            }}
            data-testid="conv-copy-request"
          >
            Copy
          </Button>
        </p>
      )}
      <div className="decision">
        {d?.retryable === true && (
          <Button size="sm" variant="primary" onClick={() => onResume(taskId)} data-testid="conv-retry">
            Retry
          </Button>
        )}
        {promptText && (
          <Button
            size="sm"
            onClick={() => {
              navigator.clipboard
                .writeText(promptText)
                .then(() => setNote("Your prompt is copied."))
                .catch(() => setNote("Copying is unavailable here."));
            }}
            data-testid="conv-copy-prompt"
          >
            Copy your prompt
          </Button>
        )}
        {note && (
          <span className="meta" role="status">
            {note}
          </span>
        )}
      </div>
    </div>
  );
}
