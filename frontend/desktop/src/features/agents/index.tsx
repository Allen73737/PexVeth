import { useState } from "react";
import { StudioActivity } from "./Activity";
import { MyAgents } from "./MyAgents";

const TABS = [
  { id: "mine", label: "My agents" },
  { id: "activity", label: "Studio activity" },
] as const;

export default function AgentsWorkspace() {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("mine");
  return (
    <div className="extensions">
      <div className="segmented extensions__tabs" role="tablist" aria-label="Agents">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`agents-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="agents-panel" className="segmented__item" onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="agents-panel" aria-labelledby={`agents-tab-${tab}`}>
        {tab === "mine" ? <MyAgents /> : <StudioActivity />}
      </div>
    </div>
  );
}
