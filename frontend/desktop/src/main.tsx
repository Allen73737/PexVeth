import "@pexveth/design-system";
import "./styles/app.css";
import "./styles/account.css";
import "./styles/chat.css";
import "./styles/hub.css";
import "./styles/agents.css";
import "./styles/face.css";
import "./styles/studio.css";
import "./styles/workflows.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppShell } from "./layouts/AppShell";
import { sessionActions } from "./stores/session";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false },
  },
});

void sessionActions.restore();

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AppShell />
    </QueryClientProvider>
  </StrictMode>,
);
