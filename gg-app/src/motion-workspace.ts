/** Folder name of GG Motion's video workspace inside the projects root. */
export const MOTION_FOLDER_NAME = "GG Motion";
/** Folder name of GG Chat's workspace inside the projects root. */
export const CHAT_FOLDER_NAME = "GG Chat";

/** `name` inside the projects root, joined with the root's own separator. */
function workspaceFolderPath(projectsRoot: string, name: string): string {
  const sep = projectsRoot.includes("\\") && !projectsRoot.includes("/") ? "\\" : "/";
  const root = projectsRoot.replace(/[\\/]+$/, "");
  return `${root}${sep}${name}`;
}

/** GG Motion's workspace path inside the projects root. */
export function motionWorkspacePath(projectsRoot: string): string {
  return workspaceFolderPath(projectsRoot, MOTION_FOLDER_NAME);
}

/** GG Chat's workspace path inside the projects root. */
export function chatWorkspacePath(projectsRoot: string): string {
  return workspaceFolderPath(projectsRoot, CHAT_FOLDER_NAME);
}

/** Comparable form of a folder path; Windows ones ignore case and slash direction. */
function folderKey(path: string): string {
  const windows = /^([a-z]:|\\\\)/i.test(path);
  return (windows ? path.replace(/\\/g, "/").toLowerCase() : path).replace(/[\\/]+$/, "");
}

/**
 * GG Chat's and GG Motion's workspaces are never code projects. Until the
 * projects root is known (null), any folder with one of their names counts.
 */
export function isReservedWorkspace(path: string, projectsRoot: string | null): boolean {
  const root = projectsRoot?.trim();
  if (!root) {
    const name = path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop();
    return name === CHAT_FOLDER_NAME || name === MOTION_FOLDER_NAME;
  }
  const key = folderKey(path);
  return key === folderKey(chatWorkspacePath(root)) || key === folderKey(motionWorkspacePath(root));
}
