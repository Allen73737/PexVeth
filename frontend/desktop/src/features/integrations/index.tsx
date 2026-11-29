import { WorkspaceIntro } from "../../layouts/WorkspaceIntro";

const SCOPE = [
  "Connections via API, OAuth, MCP, Git, CLI or custom endpoints",
  "GitHub, Notion, Google Drive, Slack, Linear, Jira, Figma and custom services",
  "Clear separation of public website inspection from authenticated access",
];

export default function IntegrationsWorkspace() {
  return <WorkspaceIntro id="integrations" milestone={7} scope={SCOPE} />;
}
