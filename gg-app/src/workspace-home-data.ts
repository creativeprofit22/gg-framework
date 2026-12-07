import { createContext } from "react";
import type { SidebarProject } from "./useWindowSessions";

/**
 * Local Fork: what a pane's Home shows (recent projects, setup state), read
 * once per window by the Studio chrome. Panes must not run the sidebar hooks
 * themselves, or every pane would poll sessions and track unread marks again.
 */
export interface WorkspaceHomeData {
  readonly projects: readonly SidebarProject[];
  readonly setup: {
    readonly folderSet: boolean;
    readonly providerConnected: boolean;
    readonly ready: boolean;
    readonly checked: boolean;
  };
  /** Re-read setup and the project list (after Settings changed them). */
  readonly refresh: () => void;
}

export const WorkspaceHomeContext = createContext<WorkspaceHomeData>({
  projects: [],
  setup: { folderSet: false, providerConnected: false, ready: false, checked: false },
  refresh: () => undefined,
});
