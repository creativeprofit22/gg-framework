import { ASIDE_MIN, MAIN_MIN, asideWidthFor } from "./AppShell";

export type PaneMapMode = "side" | "cover";

export interface PaneMapLayout {
  mode: PaneMapMode;
  width: number;
  min: number;
  max: number;
}

/**
 * Pure: how a pane shows its Feature map. A pane with room for both floors puts the map beside
 * its chat; a narrower one lays the map over that pane only, never over its neighbours.
 */
export function paneMapLayout(paneWidth: number, chosen: number | null): PaneMapLayout {
  const room = Math.max(0, Math.round(paneWidth));
  // Not the window's 960px overlay width: a lone pane beside the open sidebar is ~912px at 1280.
  if (room < ASIDE_MIN + MAIN_MIN) return { mode: "cover", width: room, min: room, max: room };
  return { mode: "side", ...asideWidthFor(room, chosen) };
}
