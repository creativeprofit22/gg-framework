export { systemClock, assertDeadline, type DriverClock } from "./clock.js";
export {
  DevCdpClient,
  type ControlClient,
  type ControlSocket,
  type ControlSocketEvent,
  type DevCdpClientOptions,
  type DevCdpConnectOptions,
} from "./control-client.js";
export {
  AmbiguousTargetError,
  connectToDevWebview,
  findAppTarget,
  isAppPageTarget,
  isAppWindowTarget,
  listTargets,
  type DevTarget,
  type FetchLike,
  type FindAppTargetOptions,
} from "./targets.js";
export {
  createIsolatedProfile,
  devAppEnvironment,
  sanitizedSmokeEnvironment,
  skipFirstRunSetup,
  type DevAppEnvironmentOptions,
  type DevAppWindow,
  type IsolatedProfile,
  type SmokeEnvironment,
} from "./profile.js";
export {
  captureScreenshot,
  clickAt,
  insertText,
  MODIFIERS,
  pointerMove,
  pointerPress,
  pointerRelease,
  pressKey,
  resolveKey,
  wheelAt,
  type InputClient,
  type KeyDescriptor,
  type Point,
} from "./input.js";
export {
  attachDevApp,
  descendantsFromTable,
  launchDevApp,
  terminateVerified,
  type AttachDevAppOptions,
  type DevAppChild,
  type DevAppSession,
  type LaunchDevAppOptions,
  type SpawnDevApp,
  type VerifiedTerminationDependencies,
} from "./launch.js";
export {
  describePageState,
  observeScript,
  paneElementScript,
  parsePageState,
  type FocusedElement,
  type PageState,
  type PaneSelector,
} from "./observe.js";
export {
  condition,
  draftEquals,
  elementAppears,
  elementGone,
  focusOn,
  pageChanged,
  promptStarted,
  textAppears,
  textGone,
  typedIntoEmptyComposer,
  type Expectation,
  type ExpectationOptions,
  type Judgement,
  type Observation,
} from "./expectations.js";
export {
  createDevAppDriver,
  DevAppActionError,
  type ActionOptions,
  type ActionOutcome,
  type BlockReason,
  type CheckedActionOptions,
  type DevAppDriver,
  type DevAppDriverOptions,
  type ModifierName,
  type Verdict,
} from "./driver.js";
export {
  describeElement,
  formatElement,
  formatSnapshot,
  isRef,
  parseSnapshot,
  refLocatorScript,
  snapshotScript,
  SNAPSHOT_LIMITS,
  type SnapshotElement,
  type SnapshotScriptOptions,
  type UiSnapshot,
} from "./snapshot.js";
export { seedAgentPaneScript, WORKSPACE_LAYOUT_KEY } from "./workspace.js";
export {
  configureFakeProvider,
  FAKE_PROVIDER_MODEL,
  fakeReply,
  lastUserText,
  startFakeProvider,
  type FakeProvider,
} from "./fake-provider.js";
export { seedClaudeCode } from "./claude-code-seed.js";
