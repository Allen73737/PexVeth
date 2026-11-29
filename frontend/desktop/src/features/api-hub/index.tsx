import { WorkspaceIntro } from "../../layouts/WorkspaceIntro";

const SCOPE = [
  "OpenAI-compatible gateway at /v1/chat/completions with streaming",
  "API keys: create, scope, expire, rotate, revoke (shown once, stored hashed)",
  "Virtual models that resolve to routing policies with fallbacks",
  "Usage metering from real requests, with provider-reported vs estimated tokens",
  "Developer playground, model catalog and documentation",
];

export default function ApiHubWorkspace() {
  return <WorkspaceIntro id="api" milestone={4} scope={SCOPE} />;
}
