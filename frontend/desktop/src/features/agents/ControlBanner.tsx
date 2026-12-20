import { MousePointerClick } from "lucide-react";
import { Button } from "@pexveth/shared-ui";
import { stopComputer, useDesktop, useDesktopSync } from "./desktop";

/** Always visible while an agent may use the PC. */
export function ControlBanner() {
  useDesktopSync();
  const agent = useDesktop((s) => s.controlling);
  if (!agent) return null;
  return (
    <div className="control-banner" role="status">
      <MousePointerClick size={15} aria-hidden />
      <span>{agent.name} can use this computer. Press Esc anywhere to stop.</span>
      <Button size="sm" onClick={() => void stopComputer()}>
        Stop
      </Button>
    </div>
  );
}
