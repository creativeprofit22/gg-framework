import { describe, expect, it } from "vitest";
import { chatWorkspacePath, isReservedWorkspace, motionWorkspacePath } from "./motion-workspace";

describe("motionWorkspacePath", () => {
  it.each([
    ["/Users/me/Projects", "/Users/me/Projects/GG Motion"],
    ["/Users/me/Projects/", "/Users/me/Projects/GG Motion"],
    ["C:\\Users\\me\\Projects", "C:\\Users\\me\\Projects\\GG Motion"],
    ["C:\\Users\\me\\Projects\\", "C:\\Users\\me\\Projects\\GG Motion"],
    ["C:/Users/me/Projects", "C:/Users/me/Projects/GG Motion"],
  ])("places the Motion folder inside %s", (root, expected) => {
    expect(motionWorkspacePath(root)).toBe(expected);
  });
});

describe("chatWorkspacePath", () => {
  it.each([
    ["/Users/me/Projects", "/Users/me/Projects/GG Chat"],
    ["/Users/me/Projects/", "/Users/me/Projects/GG Chat"],
    ["C:\\Users\\me\\Projects", "C:\\Users\\me\\Projects\\GG Chat"],
  ])("places the Chat folder inside %s", (root, expected) => {
    expect(chatWorkspacePath(root)).toBe(expected);
  });
});

describe("isReservedWorkspace", () => {
  it.each([
    ["/projects/GG Chat/", "/projects", true],
    ["/projects/GG Motion", "/projects/", true],
    ["/work/GG Chat", "/projects", false],
    ["/projects/app/GG Motion", "/projects", false],
    ["/Projects/GG Chat", "/projects", false],
    // The daemon reports backslashes even when the saved root has forward ones.
    ["E:\\Projects\\GG Chat", "e:/Projects/", true],
    ["E:\\Work\\GG Chat", "E:\\Projects", false],
    ["/work/GG Chat", null, true],
  ])("%s under root %s: %s", (path, root, expected) => {
    expect(isReservedWorkspace(path, root)).toBe(expected);
  });
});
