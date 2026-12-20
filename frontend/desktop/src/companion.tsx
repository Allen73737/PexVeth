import "@pexveth/design-system";
import "./styles/face.css";
import "./styles/companion.css";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AppWindow, X } from "lucide-react";
import { AgentFace } from "./features/agents/Face";
import type { Look } from "./features/agents/desktop";

/** The companion window: one character, its speech bubble, and two buttons on hover. */
function Companion() {
  const [look, setLook] = useState<Look | null>(null);
  const [walk, setWalk] = useState(0);
  useEffect(() => {
    void invoke<Look>("companion_state").then(setLook);
    const offs = [listen<Look>("companion", (e) => setLook(e.payload)), listen<number>("companion-walk", (e) => setWalk(e.payload))];
    return () => offs.forEach((off) => void off.then((f) => f()));
  }, []);
  if (!look) return null;
  return (
    <main className="companion" data-tauri-drag-region data-walk={walk} aria-label={look.name}>
      {look.text ? (
        <p className="companion__bubble" role="status">
          {look.text}
        </p>
      ) : (
        <div className="companion__actions">
          <button type="button" aria-label="Open PexVeth" title="Open PexVeth" onClick={() => void invoke("companion_open_main")}>
            <AppWindow size={14} />
          </button>
          <button type="button" aria-label={`Hide ${look.name}`} title="Hide" onClick={() => void invoke("companion_hide")}>
            <X size={14} />
          </button>
        </div>
      )}
      <AgentFace agent={look} size={130} mood={look.mood} />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Companion />);
