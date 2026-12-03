import { useEffect, useRef, useState } from "react";
import { LogOut, Settings, UserRound } from "lucide-react";
import { Spinner } from "@pexveth/shared-ui";
import { AuthDialog, type AuthMode } from "../features/account/AuthDialog";
import { useLayout } from "../stores/layout";
import { notify } from "../stores/notifications";
import { sessionActions, useSession } from "../stores/session";

export function initials(name: string | null, email: string): string {
  const source = name?.trim() || email.split("@")[0] || "?";
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}` : source.slice(0, 2);
  return letters.toUpperCase();
}

export function AccountMenu() {
  const { status, user } = useSession();
  const openSettings = useLayout((s) => s.openSettings);
  const [menuOpen, setMenuOpen] = useState(false);
  const [auth, setAuth] = useState<AuthMode | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  if (status === "restoring") {
    return (
      <div className="account account--pending">
        <Spinner label="Restoring session" />
      </div>
    );
  }

  if (status === "signed_out" || !user) {
    return (
      <>
        <button type="button" className="account__signin" onClick={() => setAuth("sign_in")}>
          <UserRound size={14} strokeWidth={1.75} />
          Sign in
        </button>
        <AuthDialog open={auth !== null} mode={auth ?? "sign_in"} onClose={() => setAuth(null)} />
      </>
    );
  }

  return (
    <div className="account" ref={root}>
      <button
        type="button"
        className="account__avatar"
        aria-label={`Account: ${user.displayName ?? user.email}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((v) => !v)}
      >
        {initials(user.displayName, user.email)}
      </button>
      {menuOpen && (
        <div className="menu" role="menu" aria-label="Account">
          <div className="menu__header">
            <p className="menu__name">{user.displayName ?? "PexVeth account"}</p>
            <p className="menu__email">{user.email}</p>
          </div>
          <button
            type="button"
            role="menuitem"
            className="menu__item"
            onClick={() => {
              setMenuOpen(false);
              openSettings("account");
            }}
          >
            <Settings size={14} strokeWidth={1.75} /> Account settings
          </button>
          <button
            type="button"
            role="menuitem"
            className="menu__item"
            onClick={() => {
              setMenuOpen(false);
              void sessionActions.signOut().then(() => notify({ tone: "info", title: "Signed out" }));
            }}
          >
            <LogOut size={14} strokeWidth={1.75} /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}
