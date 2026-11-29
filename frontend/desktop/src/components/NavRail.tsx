import { WORKSPACES, type WorkspaceDef } from "../navigation/workspaces";
import { useLayout } from "../stores/layout";

export function NavRail() {
  const products = WORKSPACES.filter((w) => w.group === "product");
  const platform = WORKSPACES.filter((w) => w.group === "platform" && w.id !== "settings");
  const settings = WORKSPACES.find((w) => w.id === "settings")!;

  return (
    <nav className="rail" aria-label="Main navigation">
      <ul className="rail__group">
        {products.map((w) => (
          <RailItem key={w.id} ws={w} />
        ))}
      </ul>
      <div className="rail__divider" role="separator" />
      <ul className="rail__group">
        {platform.map((w) => (
          <RailItem key={w.id} ws={w} />
        ))}
      </ul>
      <ul className="rail__group rail__group--end">
        <RailItem ws={settings} />
      </ul>
    </nav>
  );
}

function RailItem({ ws }: { ws: WorkspaceDef }) {
  const active = useLayout((s) => s.activeWorkspace === ws.id);
  const setActive = useLayout((s) => s.setActiveWorkspace);
  const Icon = ws.icon;
  return (
    <li>
      <button
        type="button"
        className="rail__item"
        aria-current={active ? "page" : undefined}
        aria-label={ws.label}
        title={`${ws.label}  (Ctrl+${ws.index})`}
        onClick={() => setActive(ws.id)}
      >
        <Icon size={18} strokeWidth={1.6} />
        <span className="rail__label">{ws.label}</span>
      </button>
    </li>
  );
}
