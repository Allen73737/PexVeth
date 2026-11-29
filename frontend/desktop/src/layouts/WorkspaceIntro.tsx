import type { WorkspaceId } from "@pexveth/shared-types";
import { getWorkspace } from "../navigation/workspaces";

interface WorkspaceIntroProps {
  id: WorkspaceId;
  milestone: number;
  /** What this workspace will contain. Shown verbatim; it describes plans, not current capability. */
  scope: string[];
}

/**
 * Honest status for a workspace whose feature set is not built yet.
 * Deliberately contains no actions: nothing here pretends to work.
 */
export function WorkspaceIntro({ id, milestone, scope }: WorkspaceIntroProps) {
  const ws = getWorkspace(id);
  const Icon = ws.icon;
  return (
    <div className="ws-intro">
      <div className="ws-intro__head">
        <Icon size={22} strokeWidth={1.5} className="ws-intro__icon" />
        <div>
          <h1 className="ws-intro__title">{ws.label}</h1>
          <p className="ws-intro__summary">{ws.summary}</p>
        </div>
      </div>
      <p className="ws-intro__status" role="status">
        <span className="ws-intro__badge">Milestone {milestone}</span>
        Not available in this build yet.
      </p>
      <h2 className="ws-intro__scope-title">Planned scope</h2>
      <ul className="ws-intro__scope">
        {scope.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
    </div>
  );
}
