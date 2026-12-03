import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Sparkles, Wand2 } from "lucide-react";
import type { Skill } from "@pexveth/api-contracts";
import { IconButton, Spinner } from "@pexveth/shared-ui";
import { useLayout } from "../../stores/layout";
import { listSkills, skillKeys } from "../extensions/api";
import { SkillRunner } from "../extensions/SkillRunner";

/** Composer button: pick a skill, fill in its fields, and the result lands in the message box. */
export function SkillPicker({ disabled }: { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState<Skill | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const skills = useQuery({ queryKey: skillKeys.list, queryFn: listSkills, enabled: open, staleTime: 30_000 });

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="skill-picker" ref={root}>
      <IconButton label="Use a skill" className="composer__attach" disabled={disabled} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Sparkles size={15} strokeWidth={1.75} />
      </IconButton>
      {open && (
        <div className="skill-picker__menu" role="menu" aria-label="Skills">
          <p className="skill-picker__title">Skills</p>
          {skills.isPending ? (
            <Spinner label="Loading skills" />
          ) : skills.isError ? (
            <p className="muted">Could not load skills.</p>
          ) : skills.data.length === 0 ? (
            <p className="muted skill-picker__empty">No skills yet.</p>
          ) : (
            <ul>
              {skills.data.slice(0, 12).map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    role="menuitem"
                    className="skill-picker__item"
                    onClick={() => {
                      setOpen(false);
                      setRunning(s);
                    }}
                  >
                    <span className="skill-picker__name">{s.name}</span>
                    {s.description && <span className="skill-picker__desc">{s.description}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            className="skill-picker__manage"
            onClick={() => {
              setOpen(false);
              useLayout.getState().setActiveWorkspace("extensions");
            }}
          >
            <Wand2 size={14} strokeWidth={1.6} aria-hidden /> Manage skills
          </button>
        </div>
      )}
      <SkillRunner skill={running} onClose={() => setRunning(null)} />
    </div>
  );
}
