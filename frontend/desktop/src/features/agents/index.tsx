import { WorkspaceIntro } from "../../layouts/WorkspaceIntro";

const SCOPE = [
  "Agent Control Center: active agents, status, progress and resource use",
  "Pause, resume, stop, retry; approve risky actions",
  "Logs, change review and checkpoints",
];

export default function AgentsWorkspace() {
  return <WorkspaceIntro id="agents" milestone={6} scope={SCOPE} />;
}
