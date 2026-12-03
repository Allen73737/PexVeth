import { useEffect, useState } from "react";
import { Copy, Minus, Search, Square, X } from "lucide-react";
import { Kbd } from "@pexveth/shared-ui";
import { getWorkspace } from "../navigation/workspaces";
import { isNative, windowControls } from "../services/native";
import { useLayout } from "../stores/layout";
import { AccountMenu } from "./AccountMenu";
import { BrandMark } from "./BrandMark";

type Controls = Awaited<ReturnType<typeof windowControls>>;

export function TitleBar() {
  const active = useLayout((s) => s.activeWorkspace);
  const setPaletteOpen = useLayout((s) => s.setPaletteOpen);
  const [controls, setControls] = useState<Controls | null>(null);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isNative()) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void windowControls().then(async (c) => {
      if (cancelled) return;
      setControls(c);
      setMaximized(await c.isMaximized());
      unlisten = await c.onResized(() => void c.isMaximized().then(setMaximized));
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar__brand" data-tauri-drag-region>
        <BrandMark />
        <span className="titlebar__name" data-tauri-drag-region>
          PexVeth
        </span>
        <span className="titlebar__sep" aria-hidden>
          /
        </span>
        <span className="titlebar__workspace" data-tauri-drag-region>
          {getWorkspace(active).label}
        </span>
      </div>

      <button type="button" className="titlebar__search" onClick={() => setPaletteOpen(true)}>
        <Search size={13} strokeWidth={1.75} />
        <span>Search or run a command</span>
        <Kbd keys="Ctrl+K" />
      </button>

      <div className="titlebar__controls">
        <AccountMenu />
        {controls && (
          <>
            <button type="button" className="wincontrol" aria-label="Minimize" onClick={() => void controls.minimize()}>
              <Minus size={14} strokeWidth={1.5} />
            </button>
            <button
              type="button"
              className="wincontrol"
              aria-label={maximized ? "Restore" : "Maximize"}
              onClick={() => void controls.toggleMaximize()}
            >
              {maximized ? <Copy size={12} strokeWidth={1.5} /> : <Square size={12} strokeWidth={1.5} />}
            </button>
            <button type="button" className="wincontrol wincontrol--close" aria-label="Close" onClick={() => void controls.close()}>
              <X size={15} strokeWidth={1.5} />
            </button>
          </>
        )}
      </div>
    </header>
  );
}
