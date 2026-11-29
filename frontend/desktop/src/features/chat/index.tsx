import { WorkspaceIntro } from "../../layouts/WorkspaceIntro";

const SCOPE = [
  "Conversations with history, search, folders, pins, branching and export",
  "Streaming responses from Groq, OpenRouter, NVIDIA NIM, Cloudflare Workers AI, Ollama, LM Studio and custom endpoints",
  "Capability-aware model selection, routing and visible fallback",
  "Document, image and spreadsheet analysis; web research with real citations",
  "Model Arena, parallel answers, synthesis, prompt library and custom assistants",
];

export default function ChatWorkspace() {
  return <WorkspaceIntro id="chat" milestone={3} scope={SCOPE} />;
}
