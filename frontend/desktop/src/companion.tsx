import "@pexveth/design-system";
import "./styles/face.css";
import "./styles/companion.css";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AppWindow, ArrowUp, MessageCircle, X } from "lucide-react";
import { AgentFace } from "./features/agents/Face";
import type { Look } from "./features/agents/desktop";
import { Markdown } from "./features/chat/Markdown";

const setPanel = (open: boolean) => void invoke("companion_panel", { open });

/** The companion window: one character, its speech bubble, and a box to ask it something. */
function Companion() {
  const [look, setLook] = useState<Look | null>(null);
  const [walk, setWalk] = useState(0);
  const [act, setAct] = useState("");
  const [gaze, setGaze] = useState<[number, number]>([0, 0]);
  useEffect(() => {
    void invoke<Look>("companion_state").then(setLook);
    const offs = [
      listen<Look>("companion", (e) => setLook(e.payload)),
      listen<number>("companion-walk", (e) => setWalk(e.payload)),
      listen<string>("companion-act", (e) => setAct(e.payload)),
      listen<[number, number]>("companion-gaze", (e) => setGaze(e.payload)),
    ];
    return () => offs.forEach((off) => void off.then((f) => f()));
  }, []);
  if (!look) return null;
  return (
    <main
      className="companion"
      data-tauri-drag-region
      data-walk={walk}
      data-act={act}
      data-gaze={look.wander || undefined}
      style={{ "--gaze-x": gaze[0], "--gaze-y": gaze[1] } as CSSProperties}
      aria-label={look.name}
    >
      {look.panel ? (
        <Ask look={look} />
      ) : look.text ? (
        <p className="companion__bubble" role="status">
          {look.text}
        </p>
      ) : (
        <div className="companion__actions">
          <button type="button" aria-label={`Ask ${look.name}`} title={`Ask ${look.name}`} onClick={() => setPanel(true)}>
            <MessageCircle size={14} />
          </button>
          <OpenButton />
          <button type="button" aria-label={`Hide ${look.name}`} title="Hide" onClick={() => void invoke("companion_hide")}>
            <X size={14} />
          </button>
        </div>
      )}
      <AgentFace agent={look} size={130} mood={look.mood} />
    </main>
  );
}

const OpenButton = () => (
  <button type="button" aria-label="Open PexVeth" title="Open PexVeth" onClick={() => void invoke("companion_open_main")}>
    <AppWindow size={14} />
  </button>
);

function Ask({ look }: { look: Look }) {
  const [text, setText] = useState("");
  const [asked, setAsked] = useState("");
  const box = useRef<HTMLInputElement>(null);
  const busy = look.mood !== "idle";
  useEffect(() => void box.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPanel(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const question = text.trim();
    if (!question || busy) return;
    setAsked(question);
    setText("");
    void invoke("companion_ask", { text: question });
  };
  return (
    <section className="ask" aria-label={`Ask ${look.name}`}>
      <header className="ask__head" data-tauri-drag-region>
        <strong data-tauri-drag-region>{look.name}</strong>
        <OpenButton />
        <button type="button" aria-label="Close" title="Close (Esc)" onClick={() => setPanel(false)}>
          <X size={14} />
        </button>
      </header>
      {(asked || look.answer || busy) && (
        <div className="ask__talk" aria-live="polite">
          {asked && <p className="ask__question">{asked}</p>}
          {look.answer ? <Markdown text={look.answer} /> : busy && <p className="ask__wait">{look.text || "Thinking…"}</p>}
        </div>
      )}
      <form className="ask__form" onSubmit={submit}>
        <input ref={box} aria-label="Your question" placeholder="Ask anything" maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" aria-label="Send" disabled={!text.trim() || busy}>
          <ArrowUp size={15} strokeWidth={2.2} />
        </button>
      </form>
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<Companion />);
