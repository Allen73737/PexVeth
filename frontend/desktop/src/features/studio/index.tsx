import { WorkspaceIntro } from "../../layouts/WorkspaceIntro";

const SCOPE = [
  "Monaco editor, file explorer, cross-file search and diff viewer",
  "Integrated terminal (PowerShell, Command Prompt, Git Bash)",
  "Git status, staging, commits, branches and history",
  "Agent modes: Ask, Plan, Agent, Debug, Review, Architect",
  "Supervised Claude Code CLI and Antigravity CLI sessions",
];

export default function StudioWorkspace() {
  return <WorkspaceIntro id="studio" milestone={5} scope={SCOPE} />;
}
