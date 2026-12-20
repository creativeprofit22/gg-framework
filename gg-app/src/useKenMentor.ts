import { useCallback, useRef, useState } from "react";
import type { KenRunIdentity, KenState, KenTarget } from "@kenkaiiii/gg-core/desktop-session-ux";
import type { Dispatch, SetStateAction } from "react";
import { getState as getPrimaryState, type PaneAgentClient, type SidecarEvent } from "./agent";
import type { Item } from "./App";
import { readChatError } from "./chat-error";
import { filledReply, type LiveTextStore } from "./live-text";

/**
 * Ken Kai (mentor agent) client state + event handling, extracted from App.tsx.
 *
 * Ken runs as a second, read-only agent alongside the GG Coder build session, so
 * his activity is fully independent: his own running flag, run start and token
 * count for his activity bar, plus his own streaming bubble in the shared
 * transcript. All of it is
 * driven by the `ken_*` family of SSE events, which `handleKenEvent` consumes.
 *
 * The hook owns no transcript array of its own — it appends/updates Ken bubbles
 * through the App's `setItems` (so Ken's messages interleave with the build
 * transcript) and mints ids with the App's shared `nextId` (so ids stay globally
 * unique). Only the `Item` type is imported, type-only, so there's no runtime
 * import cycle with App.
 */
export interface KenMentor {
  /** True while Ken is mid-run (drives his activity bar's visibility). */
  kenRunning: boolean;
  /** Accumulated output tokens for Ken's current run. */
  kenTokens: number;
  /** Timestamp (ms) Ken's run began, or null when idle. */
  kenRunStartTs: number | null;
  /**
   * Handle one `ken_*` SSE event. Returns true when the event belonged to Ken
   * and was consumed, so the caller can early-return; false for anything else.
   */
  handleKenEvent: (e: SidecarEvent) => boolean;
  hydrateKen: (value: unknown, replaceHistory?: boolean) => void;
  clearKenStream: () => void;
  captureKenHydration: () => (value: unknown) => void;
  captureKenTarget: () => KenTarget | null;
  captureKenRun: () => KenRunIdentity | null;
  captureKenOperation: () => () => boolean;
}

export function useKenMentor(opts: {
  setItems: Dispatch<SetStateAction<Item[]>>;
  nextId: () => number;
  /** Where Ken's streaming reply grows until it ends (live-text.ts). */
  liveText: LiveTextStore;
  /** The pane whose sidecar copy fills a missed reply; the primary pane when absent. */
  client?: Pick<PaneAgentClient, "getState">;
}): KenMentor {
  const { setItems, nextId, liveText, client } = opts;
  const getState = client?.getState ?? getPrimaryState;

  const [kenRunning, setKenRunning] = useState(false);
  // Ken's own activity metrics for his activity bar's elapsed/tokens readout.
  const [kenTokens, setKenTokens] = useState(0);
  const [kenRunStartTs, setKenRunStartTs] = useState<number | null>(null);
  const kenTokensRef = useRef(0);
  // Id of the active Ken streaming bubble (null when Ken isn't streaming).
  const kenStreamingIdRef = useRef<number | null>(null);
  const authority = useRef<KenState | null>(null);
  const authorityVersion = useRef(0);
  const operationVersion = useRef(0);
  const closedRuns = useRef(new Set<string>());
  // Ends the CURRENT Ken streaming bubble (also called mid-turn on tool calls to
  // break the bubble so post-tool text starts a fresh paragraph), writing its
  // final text into `items` once.
  const endKenStreaming = useCallback(() => {
    const current = kenStreamingIdRef.current;
    kenStreamingIdRef.current = null;
    if (current === null) return;
    const final = liveText.get(current);
    if (final !== undefined) {
      setItems((prev) =>
        prev.map((it) => (it.kind === "ken" && it.id === current ? { ...it, text: final } : it)),
      );
    }
    liveText.release(current);
  }, [liveText, setItems]);
  const clearStream = useCallback(() => {
    // Commit the open bubble's streamed text before dropping it, so a run or
    // history boundary never truncates the bubble to its first chunk.
    endKenStreaming();
    kenTokensRef.current = 0;
    setKenRunning(false);
    setKenTokens(0);
    setKenRunStartTs(null);
  }, [endKenStreaming]);
  const hydrateKen = useCallback(
    (value: unknown, replaceHistory = false) => {
      authorityVersion.current++;
      const v = value as Partial<KenState> | null | undefined;
      const valid =
        v &&
        typeof v.conversationId === "string" &&
        v.conversationId.length > 0 &&
        typeof v.activationEpoch === "string" &&
        v.activationEpoch.length > 0 &&
        (v.activeRunId === null || (typeof v.activeRunId === "string" && v.activeRunId.length > 0));
      const next = valid ? ({ ...v } as KenState) : null;
      const prev = authority.current;
      const targetChanged =
        prev?.conversationId !== next?.conversationId ||
        prev?.activationEpoch !== next?.activationEpoch;
      if (targetChanged || replaceHistory) operationVersion.current++;
      if (targetChanged) closedRuns.current.clear();
      if (next?.activeRunId && closedRuns.current.has(next.activeRunId)) next.activeRunId = null;
      if (
        replaceHistory ||
        prev?.conversationId !== next?.conversationId ||
        prev?.activationEpoch !== next?.activationEpoch ||
        prev?.activeRunId !== next?.activeRunId
      ) {
        if (!targetChanged && prev?.activeRunId && prev.activeRunId !== next?.activeRunId)
          closedRuns.current.add(prev.activeRunId);
        clearStream();
      }
      authority.current = next;
      setKenRunning(!!next?.activeRunId);
    },
    [clearStream],
  );
  const clearKenStream = useCallback(() => {
    clearStream();
    setKenRunning(!!authority.current?.activeRunId);
  }, [clearStream]);
  const captureKenHydration = useCallback(() => {
    const version = authorityVersion.current;
    return (value: unknown) => {
      if (version === authorityVersion.current) hydrateKen(value);
    };
  }, [hydrateKen]);
  const captureKenOperation = useCallback(() => {
    const owner = ++operationVersion.current;
    const captured = authority.current;
    return () =>
      owner === operationVersion.current &&
      captured?.conversationId === authority.current?.conversationId &&
      captured?.activationEpoch === authority.current?.activationEpoch &&
      captured?.activeRunId === authority.current?.activeRunId;
  }, []);
  const captureKenTarget = useCallback((): KenTarget | null => {
    const current = authority.current;
    return current
      ? { conversationId: current.conversationId, activationEpoch: current.activationEpoch }
      : null;
  }, []);
  const captureKenRun = useCallback((): KenRunIdentity | null => {
    const current = authority.current;
    return current?.activeRunId
      ? {
          conversationId: current.conversationId,
          activationEpoch: current.activationEpoch,
          runId: current.activeRunId,
        }
      : null;
  }, []);

  // Ken's streaming bubble, kept independent of GG Coder's path. The first
  // delta adds the bubble to `items`; later deltas grow it in the live-text
  // store, which re-renders only his row instead of the whole App per token.
  const appendKen = useCallback(
    (text: string) => {
      const current = kenStreamingIdRef.current;
      if (current === null) {
        const id = nextId();
        kenStreamingIdRef.current = id;
        liveText.begin(id, text);
        setItems((prev) => [...prev, { kind: "ken", id, text }]);
      } else {
        liveText.append(current, text);
      }
    },
    [liveText, setItems, nextId],
  );

  // Where Ken's reply stands, in the sidecar's count and in this window's text.
  // They part when the window missed some of it (joined mid-reply, or its
  // stream dropped); the sidecar's copy fills the gap.
  const kenReplyEndRef = useRef(0);
  const kenReplyLenRef = useRef(0);
  const fillKenGap = useCallback(
    (id: number, appAt: number, offset: number, chunk: string) => {
      void getState().then(
        (st) => {
          const sofar = typeof st.kenStreamingReply === "string" ? st.kenStreamingReply : "";
          const fill = (text: string): string | null =>
            filledReply(text, appAt, sofar, offset, chunk);
          let filled = false;
          const live = liveText.update(id, (text) => {
            const next = fill(text);
            filled = next !== null;
            return next ?? text;
          });
          if (!live) {
            setItems((prev) =>
              prev.map((it) =>
                it.kind === "ken" && it.id === id ? { ...it, text: fill(it.text) ?? it.text } : it,
              ),
            );
          } else if (filled && kenStreamingIdRef.current === id) {
            kenReplyLenRef.current += offset - appAt;
          }
        },
        () => undefined,
      );
    },
    [getState, liveText, setItems],
  );

  const handleKenEvent = useCallback(
    (e: SidecarEvent): boolean => {
      const mentorEvent = e.type.startsWith("ken_") && e.type !== "ken_model_change";
      if (!e.data || typeof e.data !== "object" || Array.isArray(e.data)) {
        if (e.type === "ready" || e.type === "extras") hydrateKen(null);
        return mentorEvent;
      }
      const d = e.data as Record<string, unknown>;
      // Reset authority is deliberately handled ONLY after reset correlation in useAgentEvents.
      if (e.type === "ready" || e.type === "extras") {
        if (e.type === "ready" || "kenState" in d) hydrateKen(d.kenState);
        return false;
      }
      if (!e.type.startsWith("ken_") || e.type === "ken_model_change") return false;
      const identity = d.ken as Partial<KenRunIdentity> | undefined;
      const current = authority.current;
      if (
        !current?.activeRunId ||
        !identity ||
        identity.conversationId !== current.conversationId ||
        identity.activationEpoch !== current.activationEpoch ||
        identity.runId !== current.activeRunId
      )
        return true;
      switch (e.type) {
        // ── Ken Kai (mentor agent) ──────────────────────────────
        // Separate event family so Ken's reply renders in its own magenta
        // bubble and never touches GG Coder's streaming bubble / tool feed.
        // Opening or reconnecting to a session: Ken's state is that session's.
        // Not consumed: the rest of the app reads `ready` too.
        case "ken_run_start":
          setKenRunning(true);
          endKenStreaming();
          // Reset Ken's activity metrics for this run (mirrors the build run_start).
          kenTokensRef.current = 0;
          setKenTokens(0);
          setKenRunStartTs(Date.now());
          return true;
        case "ken_text_delta":
          {
            const chunk = String(d.text ?? "");
            const offset = typeof d.offset === "number" ? d.offset : null;
            if (kenStreamingIdRef.current === null) {
              kenReplyEndRef.current = 0;
              kenReplyLenRef.current = 0;
            }
            const appAt = kenReplyLenRef.current;
            const missed = offset !== null && chunk !== "" && offset > kenReplyEndRef.current;
            appendKen(chunk);
            kenReplyLenRef.current += chunk.length;
            if (offset !== null) kenReplyEndRef.current = offset + chunk.length;
            const bubble = kenStreamingIdRef.current;
            if (missed && bubble !== null) fillKenGap(bubble, appAt, offset, chunk);
          }
          return true;
        // A tool runs mid-turn: end Ken's current bubble so text streamed AFTER
        // the tool starts a fresh paragraph instead of gluing onto the pre-tool
        // text ("...work.Local tools..."). Mirrors the build session's
        // tool_call_start / server_tool_call handling. Covers both client tools
        // (read/grep) and Anthropic's native server web_search.
        case "ken_tool_call_start":
        case "ken_server_tool_call":
          endKenStreaming();
          return true;
        case "ken_turn_end": {
          const usage = d.usage as { outputTokens?: number } | undefined;
          if (usage && typeof usage.outputTokens === "number") {
            kenTokensRef.current += usage.outputTokens;
            setKenTokens(kenTokensRef.current);
          }
          return true;
        }
        case "ken_run_end":
          closedRuns.current.add(current.activeRunId);
          authority.current = { ...current, activeRunId: null };
          authorityVersion.current++;
          setKenRunning(false);
          endKenStreaming();
          setKenRunStartTs(null);
          return true;
        case "ken_error": {
          closedRuns.current.add(current.activeRunId);
          authority.current = { ...current, activeRunId: null };
          authorityVersion.current++;
          setKenRunning(false);
          endKenStreaming();
          setKenRunStartTs(null);
          setItems((prev) => [
            ...prev,
            { kind: "error", id: nextId(), ...readChatError(d, "ken_error") },
          ]);
          return true;
        }
        // ken_tool_call_update / ken_tool_call_end carry Ken's read-only tool
        // activity and ken_thinking_delta his reasoning; the activity bar
        // (kenRunning) is the indicator, so they need no transcript row. (ken_tool_call_start IS handled above to break the
        // streaming bubble around mid-turn tool calls.) Consume them so the
        // caller doesn't fall through to the build-event switch.
        case "ken_thinking_delta":
        case "ken_tool_call_update":
        case "ken_tool_call_end":
          return true;
        default:
          return true;
      }
    },
    [appendKen, endKenStreaming, fillKenGap, setItems, nextId, hydrateKen],
  );

  return {
    kenRunning,
    kenTokens,
    kenRunStartTs,
    handleKenEvent,
    hydrateKen,
    clearKenStream,
    captureKenHydration,
    captureKenTarget,
    captureKenRun,
    captureKenOperation,
  };
}
