import { WorkspaceIntro } from "../../layouts/WorkspaceIntro";

const SCOPE = [
  "Skills (SKILL.md), MCP servers over stdio and HTTP, extensions and hooks",
  "Per-tool enablement, permissions and health",
  "Manifest-based permission model with integrity verification",
];

export default function ExtensionsWorkspace() {
  return <WorkspaceIntro id="extensions" milestone={6} scope={SCOPE} />;
}
