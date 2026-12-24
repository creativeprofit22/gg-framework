/* eslint-disable react-hooks/refs -- The stable lifecycle dispatcher reads its ref only when a child invokes it outside render. */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowsOutCardinalIcon,
  CopyIcon,
  DotsSixVerticalIcon,
  SquareSplitHorizontalIcon,
  SquareSplitVerticalIcon,
} from "./phosphor-icons";
import { AgentPane, type AgentPaneProps, type PreviewHost } from "./AgentPane";
import { PaneDropOverlay, PANE_DRAG_MIME } from "./PaneDropOverlay";
import { paneMapLayout } from "./pane-map-layout";
import { PRIMARY_PANE_ID } from "./pane-routing";
import { PaneSwapButton } from "./PaneSwapButton";
import {
  PANE_SWAP_HELP_ID,
  PANE_SWAP_CLOSING_REASON,
  type WorkspacePaneSwaps,
} from "./useWorkspacePaneSwaps";
import {
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  type PaneMoveRequest,
  type PanePlacement,
  type SplitDirection,
  type WorkspaceLayoutNode,
  type WorkspaceLayoutPath,
  type WorkspacePaneId,
  type WorkspacePaneValue,
} from "./workspace-layout";

import { workspaceGeometry, rectStyle, dividerStyle, paneCorners } from "./workspace-geometry";

export interface WorkspaceNodeProps {
  node: WorkspaceLayoutNode;
  swaps?: WorkspacePaneSwaps;
  path?: WorkspaceLayoutPath;
  focusedPaneId: WorkspacePaneId;
  panes: Record<string, WorkspacePaneValue>;
  windowFocused: boolean;
  canSplit: boolean;
  /** More than one pane is open, so panes can be dragged into a new arrangement. */
  canRearrange: boolean;
  rearrangementEnabled: boolean;
  onToggleRearrangement: () => void;
  activePaneDragSourceId: WorkspacePaneId | null;
  hoveredPaneDrop: { targetPaneId: WorkspacePaneId; placement: PanePlacement } | null;
  dragInstructionsId: string;
  renderPane?: (props: AgentPaneProps) => React.ReactNode;
  /** Local Fork: the window's preview aside; only the primary pane uses it. */
  previewHost?: PreviewHost;
  onFocusPane: (paneId: WorkspacePaneId) => void;
  onSnapshot: NonNullable<AgentPaneProps["onSnapshot"]>;
  onGenerationChange: (paneId: WorkspacePaneId, generation: number) => void;
  onLifecycleError: (paneId: WorkspacePaneId, error: unknown) => void;
  registerInput: NonNullable<AgentPaneProps["registerInput"]>;
  onSplitPane: (paneId: WorkspacePaneId, direction: SplitDirection) => void;
  onCopyPane: (paneId: WorkspacePaneId) => void;
  copyingPaneId: WorkspacePaneId | null;
  closingPaneIds: ReadonlySet<WorkspacePaneId>;
  onClosePane: (paneId: WorkspacePaneId) => void;
  onPaneDragStart: (paneId: WorkspacePaneId, handle: HTMLButtonElement) => void;
  onPaneDragEnd: (paneId: WorkspacePaneId) => void;
  onPaneDropHover: (targetPaneId: WorkspacePaneId, placement: PanePlacement | null) => void;
  onPaneDrop: (request: PaneMoveRequest) => void;
  onPaneDropReject: () => void;
  onResizeByKeyboard: (
    event: React.KeyboardEvent<HTMLDivElement>,
    path: WorkspaceLayoutPath,
    direction: SplitDirection,
    ratio: number,
  ) => void;
  onStartPointerResize: (
    event: React.PointerEvent<HTMLDivElement>,
    path: WorkspaceLayoutPath,
    direction: SplitDirection,
    ratio: number,
  ) => void;
}

type MapReport = Parameters<PreviewHost["report"]>[0];

function isPaneDragHandle(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".pane-drag-handle") !== null;
}

export function WorkspaceNode({ path = [], ...props }: WorkspaceNodeProps): React.ReactElement {
  const { paneGeometry, dividerGeometry } = workspaceGeometry(props.node, path);
  // Local Fork: reading order (top, then left) for a narrow window, where panes stack.
  const stackOrder = new Map(
    [...paneGeometry.entries()]
      .sort(
        ([, a], [, b]) =>
          a.rect.top.percent - b.rect.top.percent ||
          a.rect.top.pixels - b.rect.top.pixels ||
          a.rect.left.percent - b.rect.left.percent ||
          a.rect.left.pixels - b.rect.left.pixels,
      )
      .map(([paneId], index) => [paneId, index]),
  );

  return (
    <>
      {Object.keys(props.panes).map((paneId) => {
        const geometry = paneGeometry.get(paneId);
        return geometry ? (
          <WorkspaceAgentLeaf
            key={`pane:${paneId}`}
            paneId={paneId}
            style={{ ...rectStyle(geometry.rect), order: stackOrder.get(paneId) ?? 0 }}
            corners={paneCorners(geometry.rect)}
            {...props}
          />
        ) : null;
      })}
      {dividerGeometry.map((divider) => {
        const horizontal = divider.direction === "horizontal";
        return (
          <div
            key={`divider:${divider.key}`}
            className={`workspace-split workspace-split-${divider.direction}`}
            data-direction={divider.direction}
            data-split-ratio={divider.ratio}
            style={rectStyle(divider.rect)}
          >
            <div
              aria-controls={divider.controlledPaneIds
                .map((paneId) => `workspace-pane-${paneId}`)
                .join(" ")}
              aria-label={`Resize ${divider.direction} workspace panes`}
              aria-orientation={horizontal ? "vertical" : "horizontal"}
              aria-valuemax={MAX_SPLIT_RATIO}
              aria-valuemin={MIN_SPLIT_RATIO}
              aria-valuenow={Math.round(divider.ratio)}
              className={`workspace-divider workspace-divider-${divider.direction}`}
              onKeyDown={(event) =>
                props.onResizeByKeyboard(event, divider.path, divider.direction, divider.ratio)
              }
              onPointerDown={(event) =>
                props.onStartPointerResize(event, divider.path, divider.direction, divider.ratio)
              }
              role="separator"
              style={dividerStyle(divider.direction, divider.ratio)}
              tabIndex={0}
            >
              <span className="workspace-divider-line" />
            </div>
          </div>
        );
      })}
    </>
  );
}

function WorkspaceAgentLeaf({
  paneId,
  style,
  corners,
  swaps,
  focusedPaneId,
  panes,
  windowFocused,
  canSplit,
  canRearrange,
  rearrangementEnabled,
  onToggleRearrangement,
  activePaneDragSourceId,
  hoveredPaneDrop,
  dragInstructionsId,
  renderPane,
  previewHost,
  onFocusPane,
  onSnapshot,
  onGenerationChange,
  onLifecycleError,
  registerInput,
  onSplitPane,
  onCopyPane,
  copyingPaneId,
  closingPaneIds,
  onClosePane,
  onPaneDragStart,
  onPaneDragEnd,
  onPaneDropHover,
  onPaneDrop,
  onPaneDropReject,
}: Omit<WorkspaceNodeProps, "node" | "path"> & {
  paneId: WorkspacePaneId;
  style: CSSProperties;
  corners: string | undefined;
}): React.ReactElement {
  const focused = focusedPaneId === paneId;
  // Local Fork: every pane hosts its own Feature map, beside its chat or over it when narrow.
  const slotRef = useRef<HTMLElement | null>(null);
  const [mapHostEl, setMapHostEl] = useState<HTMLDivElement | null>(null);
  const [mapState, setMapState] = useState<MapReport>(null);
  const [mapCover, setMapCover] = useState(false);
  const mapOpen = mapState?.open ?? false;
  const mapWidth = mapState?.width ?? null;
  const mapOnWidth = mapState?.onWidth;
  const mapHost = useMemo<PreviewHost>(
    () => ({ element: mapHostEl, overlay: mapCover, report: setMapState }),
    [mapHostEl, mapCover],
  );
  // Sized here rather than in a render: a pane resize only sets the numbers.
  useLayoutEffect(() => {
    const slot = slotRef.current;
    const host = mapHostEl;
    if (!slot || !host || !mapOpen) return;
    const measure = (): void => {
      const { mode, width, min, max } = paneMapLayout(slot.clientWidth, mapWidth);
      for (const el of [slot, host]) el.style.setProperty("--aside-w", `${width}px`);
      Object.assign(host.dataset, { width: String(width), min: String(min), max: String(max) });
      setMapCover(mode === "cover");
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(slot);
    return () => ro.disconnect();
  }, [mapHostEl, mapOpen, mapWidth]);
  useEffect(() => {
    if (!mapHostEl || !mapOnWidth) return;
    const onWidth = (e: Event): void => mapOnWidth((e as CustomEvent<number>).detail);
    mapHostEl.addEventListener("gg-aside-width", onWidth);
    return () => mapHostEl.removeEventListener("gg-aside-width", onWidth);
  }, [mapHostEl, mapOnWidth]);
  // The pane's session header hosts its controls when it has one; panes showing
  // Home or a picker keep them floating in the pane's top-right corner.
  const [chromeSlot, setChromeSlot] = useState<HTMLElement | null>(null);
  const lifecycleErrorContextRef = useRef({ paneId, onLifecycleError });
  useLayoutEffect(() => {
    lifecycleErrorContextRef.current = { paneId, onLifecycleError };
  }, [paneId, onLifecycleError]);
  const dispatchLifecycleError = useCallback((error: unknown): void => {
    const current = lifecycleErrorContextRef.current;
    current.onLifecycleError(current.paneId, error);
  }, []);
  const [initialTarget] = useState(() => {
    const descriptor = panes[paneId];
    if (!descriptor) return null;
    return {
      mode: descriptor.mode,
      cwd: descriptor.cwd,
      sessionPath: descriptor.sessionPath,
      ...(descriptor.mode === "chat" ? { chatAgent: descriptor.chatAgent ?? "general" } : {}),
    };
  });
  const paneProps: AgentPaneProps = {
    paneId,
    kind: paneId === PRIMARY_PANE_ID ? "primary" : "auxiliary",
    focused,
    windowFocused,
    initialTarget,
    onFocus: onFocusPane,
    onSnapshot,
    onGenerationChange: (generation) => onGenerationChange(paneId, generation),
    onLifecycleError: dispatchLifecycleError,
    workspaceOwnsSessionLifecycle: true,
    registerInput,
    registerSwapViewState: swaps?.registerViewState,
    preserveWorkspaceFocus: swaps?.preserveFocus,
    paneChromeSlotRef: setChromeSlot,
    ...(paneId === PRIMARY_PANE_ID && previewHost ? { previewHost } : {}),
    mapHost,
  };

  const registerHost = swaps?.registerHost;
  const registerButton = swaps?.registerButton;
  const hostRef = useCallback(
    (el: HTMLElement | null) => {
      slotRef.current = el;
      registerHost?.(paneId, el);
    },
    [paneId, registerHost],
  );
  const buttonRef = useCallback(
    (el: HTMLButtonElement | null) => registerButton?.(paneId, el),
    [paneId, registerButton],
  );
  const leftSwapRef = useCallback(
    (el: HTMLButtonElement | null) => registerButton?.(`${paneId}:left`, el),
    [paneId, registerButton],
  );
  const rightSwapRef = useCallback(
    (el: HTMLButtonElement | null) => registerButton?.(`${paneId}:right`, el),
    [paneId, registerButton],
  );
  const swapRow = swaps?.rows.get(paneId);
  const chrome = (
    <>
      {rearrangementEnabled && (
        <button
          type="button"
          className="pane-drag-handle pane-drag-handle-agent"
          draggable
          data-pane-drag-handle={paneId}
          aria-label={`Move pane ${paneId}`}
          aria-describedby={dragInstructionsId}
          title="Drag to move this pane"
          onDragStart={(event) => {
            event.dataTransfer.setData(PANE_DRAG_MIME, paneId);
            event.dataTransfer.setData("text/plain", paneId);
            event.dataTransfer.effectAllowed = "move";
            onPaneDragStart(paneId, event.currentTarget);
          }}
          onDragEnd={() => onPaneDragEnd(paneId)}
        >
          <DotsSixVerticalIcon size={15} aria-hidden="true" />
        </button>
      )}
      <div className="workspace-pane-actions" aria-label="Pane actions">
        {focused && (
          <>
            {canRearrange && (
              <button
                type="button"
                className="workspace-rearrangement-toggle"
                aria-pressed={rearrangementEnabled}
                aria-label="Rearrange panes"
                title={rearrangementEnabled ? "Hide pane drag handles" : "Rearrange panes"}
                onClick={onToggleRearrangement}
              >
                <ArrowsOutCardinalIcon size={15} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              aria-label="Copy to New Window"
              title="Copy to New Window"
              disabled={copyingPaneId !== null}
              onClick={() => onCopyPane(paneId)}
            >
              <CopyIcon size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Split Right"
              title="Split Right"
              disabled={!canSplit}
              onClick={() => onSplitPane(paneId, "horizontal")}
            >
              <SquareSplitHorizontalIcon size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Split Down"
              title="Split Down"
              disabled={!canSplit}
              onClick={() => onSplitPane(paneId, "vertical")}
            >
              <SquareSplitVerticalIcon size={15} aria-hidden="true" />
            </button>
          </>
        )}
        {swaps &&
          swapRow?.available &&
          !closingPaneIds.has(paneId) &&
          (swapRow.middleId !== paneId ? (
            <PaneSwapButton
              paneId={paneId}
              label={`conversation ${paneId}`}
              helpId={PANE_SWAP_HELP_ID}
              unavailableReason={
                closingPaneIds.has(swapRow.middleId) ? PANE_SWAP_CLOSING_REASON : undefined
              }
              buttonRef={buttonRef}
              onSwap={swaps.swap}
            />
          ) : (
            <>
              {swapRow.paneIds.indexOf(paneId) > 0 && (
                <PaneSwapButton
                  paneId={paneId}
                  direction="left"
                  label={`conversation ${paneId}`}
                  helpId={PANE_SWAP_HELP_ID}
                  buttonRef={leftSwapRef}
                  unavailableReason={
                    closingPaneIds.has(swapRow.paneIds[swapRow.paneIds.indexOf(paneId) - 1])
                      ? PANE_SWAP_CLOSING_REASON
                      : undefined
                  }
                  onSwap={(id, _button, keyboard) => swaps.swapFromMiddle(id, "left", keyboard)}
                />
              )}
              {swapRow.paneIds.indexOf(paneId) < swapRow.paneIds.length - 1 && (
                <PaneSwapButton
                  paneId={paneId}
                  direction="right"
                  label={`conversation ${paneId}`}
                  helpId={PANE_SWAP_HELP_ID}
                  buttonRef={rightSwapRef}
                  unavailableReason={
                    closingPaneIds.has(swapRow.paneIds[swapRow.paneIds.indexOf(paneId) + 1])
                      ? PANE_SWAP_CLOSING_REASON
                      : undefined
                  }
                  onSwap={(id, _button, keyboard) => swaps.swapFromMiddle(id, "right", keyboard)}
                />
              )}
            </>
          ))}
      </div>
      {paneId !== PRIMARY_PANE_ID && (
        <button
          type="button"
          className="workspace-pane-close"
          aria-label={
            closingPaneIds.has(paneId) ? `Closing ${paneId} pane` : `Close ${paneId} pane`
          }
          title={closingPaneIds.has(paneId) ? `Closing ${paneId} pane` : `Close ${paneId} pane`}
          disabled={closingPaneIds.has(paneId)}
          onClick={() => onClosePane(paneId)}
        >
          <span aria-hidden="true">×</span>
        </button>
      )}
    </>
  );
  return (
    <section
      ref={hostRef}
      tabIndex={-1}
      aria-label={`Conversation ${paneId}`}
      className={`workspace-pane-slot${focused ? " pane-focused" : ""}${chromeSlot ? " has-header-chrome" : ""}`}
      data-pane-id={paneId}
      data-corner={corners}
      data-map={mapOpen ? (mapCover ? "cover" : "side") : undefined}
      id={`workspace-pane-${paneId}`}
      style={style}
      onPointerDownCapture={(event) => {
        if (!isPaneDragHandle(event.target)) onFocusPane(paneId);
      }}
      onFocusCapture={(event) => {
        if (!isPaneDragHandle(event.target)) onFocusPane(paneId);
      }}
    >
      {/* Pane controls come before the transcript and composer in keyboard order:
          in the session header's title row, or ahead of the body when the pane
          shows Home or a picker (absolutely positioned, so order is visual-neutral). */}
      {chromeSlot ? createPortal(chrome, chromeSlot) : chrome}
      {activePaneDragSourceId && (
        <PaneDropOverlay
          enabled={rearrangementEnabled}
          sourcePaneId={activePaneDragSourceId}
          targetPaneId={paneId}
          hoveredPlacement={
            hoveredPaneDrop?.targetPaneId === paneId ? hoveredPaneDrop.placement : null
          }
          onHover={onPaneDropHover}
          onDrop={onPaneDrop}
          onReject={onPaneDropReject}
        />
      )}
      <div className="workspace-pane-body">
        {renderPane ? renderPane(paneProps) : <AgentPane {...paneProps} />}
      </div>
      <div className="workspace-pane-map-host" ref={setMapHostEl} />
    </section>
  );
}
