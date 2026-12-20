import { AgentPane } from "./AgentPane";
import { WorkspaceShell } from "./WorkspaceShell";

export type { Item, TranscriptImage } from "./transcript-item";

export default function App(): React.ReactElement {
  return <WorkspaceShell renderPane={(props) => <AgentPane {...props} />} />;
}
