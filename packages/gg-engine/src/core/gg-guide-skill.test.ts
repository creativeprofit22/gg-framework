/**
 * The bundled `gg-guide` skill tells the agent how the desktop app works. A
 * guide that names a renamed button, a removed command or a moved file is
 * worse than none, so this fails when the app drifts away from it.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PROMPT_COMMANDS } from "./prompt-commands.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../../..");
const GUIDE = path.resolve(HERE, "../../assets/skills/gg-guide");
const REFS = path.join(GUIDE, "references");

function sourceText(dirs: string[], exts: string[]): string {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && !entry.name.startsWith("__")) walk(full);
      } else if (exts.some((e) => entry.name.endsWith(e)) && !/\.test\.[a-z]+$/.test(entry.name)) {
        out.push(fs.readFileSync(full, "utf8"));
      }
    }
  };
  for (const dir of dirs) walk(dir);
  return out.join("\n");
}

/** Compare UI text the way it reads on screen: entities, escapes and line wraps undone. */
function normalise(text: string): string {
  return text
    .replace(/&apos;|&#39;|&rsquo;|’/g, "'")
    .replace(/&quot;|&ldquo;|&rdquo;|[“”]/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;|\{" "\}/g, " ")
    .replace(/\\u2026|&hellip;/g, "…")
    .replace(/\\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

const references = fs
  .readdirSync(REFS)
  .filter((f) => f.endsWith(".md"))
  .map((file) => ({ file, text: fs.readFileSync(path.join(REFS, file), "utf8") }));
const skill = fs.readFileSync(path.join(GUIDE, "SKILL.md"), "utf8");
const appSource = normalise(sourceText([path.join(REPO, "gg-app/src")], [".ts", ".tsx"]));
const engineSource = sourceText(
  [
    path.join(REPO, "packages/gg-core/src"),
    path.join(REPO, "packages/gg-engine/src"),
    path.join(REPO, "packages/ggcoder/src"),
    path.join(REPO, "gg-app/src-tauri/src"),
  ],
  [".ts", ".rs"],
);

describe("gg-guide skill", () => {
  it("lists every reference page, and every listed page exists", () => {
    const listed = [...skill.matchAll(/`references\/([\w-]+\.md)`/g)].map((m) => m[1]);
    expect(new Set(listed)).toEqual(new Set(references.map((r) => r.file)));
  });

  it("names only UI labels the app still shows", () => {
    const missing: string[] = [];
    for (const { file, text } of references) {
      for (const [, label] of text.matchAll(/\*\*([^*]+?)\*\*/g)) {
        if (!appSource.includes(normalise(label!))) missing.push(`${file}: ${label}`);
      }
    }
    expect(missing, "bold = a UI label; reword or unbold these").toEqual([]);
  });

  it("names only slash commands the app offers", () => {
    const known = new Set(PROMPT_COMMANDS.flatMap((c) => [c.name, ...c.aliases]));
    const missing: string[] = [];
    for (const { file, text } of [...references, { file: "SKILL.md", text: skill }]) {
      for (const [, name] of text.matchAll(/`\/([a-z][a-z0-9-]*)(?=[\s`])/g)) {
        const offered =
          known.has(name!) ||
          appSource.includes(`"/${name}`) ||
          appSource.includes(`"${name}"`) ||
          engineSource.includes(`name: "${name}"`) ||
          engineSource.includes(`aliases: ["${name}"]`);
        if (!offered) missing.push(`${file}: /${name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("names only ~/.gg paths the code still uses", () => {
    const missing: string[] = [];
    for (const { file, text } of [...references, { file: "SKILL.md", text: skill }]) {
      for (const [, rest] of text.matchAll(/`~\/\.gg\/([^`]+)`/g)) {
        const first = rest!.split(/[/<]/)[0]!;
        if (first && !engineSource.includes(first)) missing.push(`${file}: ~/.gg/${rest}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

/**
 * Where each app UI file is explained. A new screen or control fails this test
 * until it is mapped to a guide page (and documented there) or marked internal,
 * so the guide can't silently fall behind the app.
 */
const COVERAGE: Record<string, string> = {
  // getting-started.md
  AppShell: "getting-started.md",
  // Local Fork: the Studio window around the split panes.
  WorkspaceStudioChrome: "getting-started.md",
  // Local Fork: Git panel, live tool output, usage and kie.ai image/video key.
  GitPanel: "code-mode.md",
  LiveToolPanel: "sessions-and-history.md",
  UsagePanel: "models-and-sign-in.md",
  KieKeyModal: "models-and-sign-in.md",
  KieCreditsRow: "models-and-sign-in.md",
  CostGuardSection: "models-and-sign-in.md",
  IconRail: "getting-started.md",
  SessionSidebar: "getting-started.md",
  SideTop: "getting-started.md",
  SidebarDivider: "getting-started.md",
  ProjectStrip: "getting-started.md",
  FoldGroup: "getting-started.md",
  FadeSwap: "getting-started.md",
  ContextMenu: "getting-started.md",
  SessionDialogs: "getting-started.md",
  ImageViewer: "sessions-and-history.md",
  StatusGlyph: "getting-started.md",
  BootSplash: "getting-started.md",
  Onboarding: "getting-started.md",
  Yaa: "getting-started.md",
  StudioHome: "getting-started.md",
  HomeView: "getting-started.md",
  HomeClock: "getting-started.md",
  HomeLead: "getting-started.md",
  AsciiHero: "getting-started.md",
  DigitalSand: "getting-started.md",
  SidebarUpdate: "getting-started.md",
  UpdateDots: "getting-started.md",
  WhatsNewLounge: "getting-started.md",
  WhatsNewModal: "getting-started.md",
  WhatsNewParts: "getting-started.md",
  WhatsNewWindow: "getting-started.md",
  AboutPage: "getting-started.md",
  ProjectPicker: "getting-started.md",
  NewProjectModal: "getting-started.md",
  WindowLayoutButton: "getting-started.md",
  ZoomController: "getting-started.md",
  BackButton: "getting-started.md",
  // Local Fork: patched local updates and picker extras.
  LocalUpdateConfirmModal: "getting-started.md",
  LocalUpdateSummaryOption: "getting-started.md",
  PickerError: "getting-started.md",
  PickerMoreMenu: "getting-started.md",
  CloseGuardHost: "getting-started.md",
  HoldToQuit: "getting-started.md",
  // sessions-and-history.md
  Deck: "sessions-and-history.md",
  WorkspaceHeaderActions: "sessions-and-history.md",
  TranscriptRow: "sessions-and-history.md",
  TranscriptRows: "sessions-and-history.md",
  TranscriptJumpControls: "sessions-and-history.md",
  ReferencedFiles: "sessions-and-history.md",
  ImageCard: "sessions-and-history.md",
  "image-gen/ImageGenCard": "sessions-and-history.md",
  "image-gen/KieJobResult": "sessions-and-history.md",
  AskBand: "sessions-and-history.md",
  CompactionNotice: "sessions-and-history.md",
  TimeMarker: "sessions-and-history.md",
  ConfirmModal: "sessions-and-history.md",
  StreamingMarkdown: "sessions-and-history.md",
  Markdown: "sessions-and-history.md",
  // Local Fork: workspace panes and review dock.
  WorkspaceShell: "sessions-and-history.md",
  WorkspaceNode: "sessions-and-history.md",
  PaneSwapButton: "sessions-and-history.md",
  PaneDropOverlay: "sessions-and-history.md",
  AgentPane: "sessions-and-history.md",
  ReviewDock: "sessions-and-history.md",
  ContextMeter: "sessions-and-history.md",
  ActivityBar: "sessions-and-history.md",
  // Local Fork: dark-theme stand-in for the deck's model key (same panel).
  DispatchSelector: "models-and-sign-in.md",
  ContinuationConfirmationModal: "sessions-and-history.md",
  ToolImageCard: "sessions-and-history.md",
  AskPanel: "sessions-and-history.md",
  CodeBlock: "sessions-and-history.md",
  CodePreview: "sessions-and-history.md",
  ChartView: "sessions-and-history.md",
  ChatChart: "sessions-and-history.md",
  MathFormula: "sessions-and-history.md",
  // code-mode.md
  Composer: "code-mode.md",
  SelectionActions: "code-mode.md",
  FileMentionMenu: "code-mode.md",
  AttachmentBar: "code-mode.md",
  SlashMenu: "code-mode.md",
  SkillMenu: "code-mode.md",
  SkillChips: "code-mode.md",
  ShellBlock: "code-mode.md",
  ShellCommandMenu: "code-mode.md",
  ScheduleHint: "code-mode.md",
  RunningSchedulesButton: "code-mode.md",
  PromptEnhancement: "code-mode.md",
  EnhanceDissolve: "code-mode.md",
  PlanReviewModal: "code-mode.md",
  PlanModeLogo: "code-mode.md",
  PlanCrew: "code-mode.md",
  TasksModal: "code-mode.md",
  NotesModal: "code-mode.md",
  CIIndicator: "code-mode.md",
  PrCard: "code-mode.md",
  GitShipModal: "code-mode.md",
  InitGitModal: "code-mode.md",
  BranchSwitcher: "code-mode.md",
  HookNotice: "code-mode.md",
  WorkingBeam: "code-mode.md",
  FoldersPanel: "code-mode.md",
  LivePreviewPanel: "code-mode.md",
  QueuedBar: "code-mode.md",
  // Local Fork: Notes/Roadmap, Opportunities and Post-check, command palette.
  ComposerStarters: "code-mode.md",
  ActionDial: "code-mode.md",
  CommandPalette: "code-mode.md",
  DeferredNotesModal: "code-mode.md",
  ProjectNotes: "code-mode.md",
  NotesRoadmap: "code-mode.md",
  NotesTabList: "code-mode.md",
  NotesModalHeader: "code-mode.md",
  NotesCurrentFocus: "code-mode.md",
  NotesHandoff: "code-mode.md",
  NotesTaskList: "code-mode.md",
  NotesTaskRowActions: "code-mode.md",
  NotesCompletedGroup: "code-mode.md",
  NotesReferences: "code-mode.md",
  NotesDisclosure: "code-mode.md",
  NotesStatusBadge: "code-mode.md",
  NotesPhaseCompletionGates: "code-mode.md",
  RoadmapDependencyList: "code-mode.md",
  RoadmapPhaseDraftReviewModal: "code-mode.md",
  RoadmapPhaseEditBatchReview: "code-mode.md",
  RoadmapPhaseEditChanges: "code-mode.md",
  RoadmapPhaseEditReview: "code-mode.md",
  RoadmapPhaseMoveBatchReview: "code-mode.md",
  RoadmapPhaseMoveReview: "code-mode.md",
  RoadmapPhaseOrderComparison: "code-mode.md",
  RoadmapReminderAlert: "code-mode.md",
  RoadmapPhaseRemoveReview: "code-mode.md",
  "notes-roadmap/NotesDeletedPhases": "code-mode.md",
  "notes-roadmap/NotesPhaseActivityView": "code-mode.md",
  "notes-roadmap/NotesPhaseDeletionDialog": "code-mode.md",
  "notes-roadmap/NotesPhaseDependencies": "code-mode.md",
  "notes-roadmap/NotesPhaseDependencyEditor": "code-mode.md",
  "notes-roadmap/NotesPhaseDetail": "code-mode.md",
  "notes-roadmap/NotesPhaseDetailState": "code-mode.md",
  "notes-roadmap/NotesPhaseMoreView": "code-mode.md",
  "notes-roadmap/NotesPhaseOverviewView": "code-mode.md",
  "notes-roadmap/NotesPhaseReconciliationBanner": "code-mode.md",
  "notes-roadmap/NotesPhaseReferencesView": "code-mode.md",
  "notes-roadmap/NotesPhaseViewNavigation": "code-mode.md",
  "notes-roadmap/NotesPhaseWaitingOn": "code-mode.md",
  "notes-roadmap/NotesStartPrerequisitesDialog": "code-mode.md",
  ProgrammaticChat: "code-mode.md",
  ProgrammaticDiscovery: "code-mode.md",
  ProgrammaticSetup: "code-mode.md",
  ProgrammaticAssessment: "code-mode.md",
  ProgrammaticAreaProgress: "code-mode.md",
  ProgrammaticCheckResults: "code-mode.md",
  ProgrammaticExecutionEvidence: "code-mode.md",
  VerifyPlanNotice: "code-mode.md",
  AppPreview: "code-mode.md",
  AgentBrowserPane: "code-mode.md",
  ProofCard: "code-mode.md",
  VideoCard: "code-mode.md",
  FeatureMapPanel: "code-mode.md",
  SidePanelTabs: "code-mode.md",
  FixAllDialog: "code-mode.md",
  FixesPanel: "code-mode.md",
  MermaidBlock: "code-mode.md",
  ToolActivity: "code-mode.md",
  WorkingLine: "code-mode.md",
  WorkProgress: "code-mode.md",
  // Local Fork: the status strip and its run details.
  StatusSlip: "code-mode.md",
  // ken-and-autopilot.md
  KenPowerBanner: "ken-and-autopilot.md",
  KenActivityBar: "ken-and-autopilot.md",
  PlanDecisionNotice: "ken-and-autopilot.md",
  SubAgentFeed: "ken-and-autopilot.md",
  AsciiLane: "ken-and-autopilot.md",
  CritterMark: "ken-and-autopilot.md",
  CritterLine: "ken-and-autopilot.md",
  PopCritter: "ken-and-autopilot.md",
  // chat-motion-goals.md
  MemoryModal: "chat-motion-goals.md",
  GoalSetup: "chat-motion-goals.md",
  GoalSettingsModal: "chat-motion-goals.md",
  GoalInstructionsField: "chat-motion-goals.md",
  GoalContextPicker: "chat-motion-goals.md",
  PlayView: "chat-motion-goals.md",
  PlaySidebar: "chat-motion-goals.md",
  PlayWorkingLine: "chat-motion-goals.md",
  ActivityCritter: "chat-motion-goals.md",
  PlayRequestsTray: "chat-motion-goals.md",
  DotCritter: "chat-motion-goals.md",
  PlayChannelNew: "chat-motion-goals.md",
  PlayDialogs: "chat-motion-goals.md",
  PlayApprovalToggles: "chat-motion-goals.md",
  PlayProjectsPane: "chat-motion-goals.md",
  PlayMemorySection: "chat-motion-goals.md",
  PlayReadProgress: "chat-motion-goals.md",
  PlayWatchToggles: "chat-motion-goals.md",
  // checklist-and-safety.md
  ChecklistScreen: "checklist-and-safety.md",
  SecurityNotice: "checklist-and-safety.md",
  // models-and-sign-in.md
  ModelPanel: "models-and-sign-in.md",
  ReasoningSlider: "models-and-sign-in.md",
  ModelSelect: "models-and-sign-in.md",
  ProvidersList: "models-and-sign-in.md",
  ProviderLoginModal: "models-and-sign-in.md",
  LocalModelsModal: "models-and-sign-in.md",
  HfPullModal: "models-and-sign-in.md",
  UsageRings: "models-and-sign-in.md",
  LoginScreen: "models-and-sign-in.md",
  "thinking-display": "models-and-sign-in.md",
  // Local Fork additions.
  QwenCloudConnectionForm: "models-and-sign-in.md",
  // settings.md
  SettingsScreen: "settings.md",
  SettingsTabBar: "settings.md",
  GeneralPage: "settings.md",
  RemotePage: "settings.md",
  PhoneSection: "settings.md",
  McpPage: "settings.md",
  KeepAwakeButton: "settings.md",
  // Local Fork additions.
  AppearanceSettings: "settings.md",
  AzureConnectionSettings: "settings.md",
  AzureConnectionForm: "settings.md",
  AzureConnectionStatusDisplay: "settings.md",
  AzureRemoveConfirmation: "settings.md",
  // Local Fork: the General tab renders SettingsModal; Steroids has its own tab.
  SettingsModal: "settings.md",
  SteroidsPage: "settings.md",
  MotionRegulator: "settings.md",
  // mcp-and-skills.md
  McpElicitModal: "mcp-and-skills.md",
  // troubleshooting-and-data.md
  AppErrorBoundary: "troubleshooting-and-data.md",
  ChatErrorNotice: "troubleshooting-and-data.md",
  Toaster: "troubleshooting-and-data.md",
  // Building blocks with no behaviour of their own to explain.
  App: "internal",
  main: "internal",
  AppBrand: "internal",
  ProviderMark: "internal",
  Icon: "internal",
  SendGlyph: "internal",
  "shell-head": "internal",
  Badge: "internal",
  Dropdown: "internal",
  FloatingSurface: "internal",
  Modal: "internal",
  "modal-embed": "internal",
  ShimmerText: "internal",
  Skeleton: "internal",
  AsciiDecode: "internal",
  TooltipLayer: "internal",
  DeckPanelHead: "internal",
  "settings-ready": "internal",
  ActionMetal: "internal",
  GlassLamp: "internal",
  InstrumentParts: "internal",
  LazyMarkdown: "internal",
  // Clockwork dark-theme faces for the activity bar and context meter.
  Escapement: "internal",
  PressureGauge: "internal",
  // Local Fork: shared test harnesses, never shipped as screens.
  "test-support/agent-pane-harness": "internal",
  "test-support/notes-roadmap-harness": "internal",
  "settings-ui": "internal",
  FadeText: "internal",
  FileIcon: "internal",
  "menu-rows": "internal",
  PerchedCritters: "internal",
  TerrainGround: "internal",
  // Not rendered anywhere at the moment.
  // Only its usage hook is used; plan usage shows in the sidebar footer.
  TitleUsageMeter: "internal",
};

describe("gg-guide coverage", () => {
  it("maps every app UI file to a guide page (or marks it internal)", () => {
    const appDir = path.join(REPO, "gg-app/src");
    const uiFiles: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx")) {
          uiFiles.push(
            path
              .relative(appDir, full)
              .replace(/\\/g, "/")
              .replace(/\.tsx$/, ""),
          );
        }
      }
    };
    walk(appDir);
    const unmapped = uiFiles.filter((f) => !(f in COVERAGE));
    expect(unmapped, "document these in gg-guide, then map them here").toEqual([]);
    const stale = Object.keys(COVERAGE).filter((f) => !uiFiles.includes(f));
    expect(stale, "these UI files are gone; drop them from the map").toEqual([]);
    const pages = new Set(references.map((r) => r.file));
    const badPages = Object.values(COVERAGE).filter((p) => p !== "internal" && !pages.has(p));
    expect(badPages).toEqual([]);
  });

  it("ends every page with common questions in the user's own words", () => {
    for (const { file, text } of references) {
      const section = text.split(/^## Common questions\s*$/m)[1];
      expect(section, `${file} has no "## Common questions"`).toBeDefined();
      expect((section!.match(/^Q: /gm) ?? []).length, file).toBeGreaterThanOrEqual(8);
    }
  });

  it("answers the questions users ask most", () => {
    const asked: Array<[string, RegExp]> = [
      ["code-mode.md", /^Q: How do I enhance my prompt\?/m],
      ["models-and-sign-in.md", /^Q: Where do I change models\?/m],
      ["sessions-and-history.md", /^Q: How do I start a new session\?/m],
      ["checklist-and-safety.md", /^Q: How do I make sure my app is safe\?/m],
      ["mcp-and-skills.md", /^Q: How do I add an MCP server\?/m],
      ["troubleshooting-and-data.md", /^Q: Where are the logs\?/m],
    ];
    for (const [file, question] of asked) {
      expect(references.find((r) => r.file === file)?.text, file).toMatch(question);
    }
  });
});
