import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  countAddedPathDirs,
  expandWindowsEnv,
  mergePathLists,
  parseRegQueryPath,
} from "./shell-path.js";

const join = (...dirs: string[]) => dirs.join(path.delimiter);

describe("countAddedPathDirs", () => {
  it("counts directories, not characters", () => {
    const before = join("/usr/bin", "/bin");
    const after = join("/opt/homebrew/bin", "/usr/bin", "/bin", "/Users/me/.local/bin");
    expect(countAddedPathDirs(before, after)).toBe(2);
  });

  it("ignores reordering, duplicates and empty entries", () => {
    const before = join("/usr/bin", "", "/bin", "/usr/bin");
    expect(countAddedPathDirs(before, join("/bin", "/usr/bin"))).toBe(0);
    expect(countAddedPathDirs("", join("/bin", "/bin"))).toBe(1);
  });
});

describe("Windows saved PATH", () => {
  it("reads the Path value from reg query output", () => {
    const out =
      "\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\.bun\\bin;C:\\Tools\r\n\r\n";
    expect(parseRegQueryPath(out)).toBe("%USERPROFILE%\\.bun\\bin;C:\\Tools");
    expect(
      parseRegQueryPath("ERROR: The system was unable to find the specified registry key"),
    ).toBeNull();
  });

  it("expands %VARS% case-insensitively and keeps unknown ones", () => {
    const env = { UserProfile: "C:\\Users\\me" };
    expect(expandWindowsEnv("%USERPROFILE%\\.bun\\bin;%NOPE%\\x", env)).toBe(
      "C:\\Users\\me\\.bun\\bin;%NOPE%\\x",
    );
  });

  it("keeps the launch PATH first and adds only missing folders", () => {
    const merged = mergePathLists(
      ["C:\\Windows\\system32;C:\\Git\\cmd", "c:\\windows\\System32\\;C:\\Users\\me\\.bun\\bin"],
      true,
    );
    expect(merged).toBe("C:\\Windows\\system32;C:\\Git\\cmd;C:\\Users\\me\\.bun\\bin");
  });
});
