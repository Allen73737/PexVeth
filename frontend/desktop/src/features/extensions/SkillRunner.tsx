import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, MessageSquareShare } from "lucide-react";
import { renderSkill, type Skill } from "@pexveth/api-contracts";
import { Button, Dialog } from "@pexveth/shared-ui";
import { useLayout } from "../../stores/layout";
import { notify } from "../../stores/notifications";
import { useChat } from "../chat/store";
import { skillKeys, updateSkill } from "./api";

/** Long-form variables (code, text, diff…) get a multi-line field. */
const MULTILINE = /code|text|diff|content|log|error|notes|body|input|data|draft/i;

/** Fill in a skill's variables, preview the result, then insert it into Chat or copy it. */
export function SkillRunner({ skill, onClose }: { skill: Skill | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => setValues({}), [skill?.id]);
  const preview = useMemo(() => (skill ? renderSkill(skill.template, values) : ""), [skill, values]);
  const missing = skill ? skill.variables.filter((v) => !values[v]?.trim()) : [];

  const recordUse = () => {
    if (!skill) return;
    void updateSkill(skill.id, { used: true })
      .then(() => queryClient.invalidateQueries({ queryKey: skillKeys.list }))
      .catch(() => undefined);
  };

  const insert = () => {
    useChat.getState().setDraft(preview);
    recordUse();
    onClose();
    useLayout.getState().setActiveWorkspace("chat");
    notify({ tone: "success", title: `“${skill?.name}” is ready in the message box`, description: "Review it, then press Enter to send." });
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(preview);
      recordUse();
      notify({ tone: "success", title: "Copied to clipboard" });
    } catch {
      notify({ tone: "error", title: "Could not copy", description: "Clipboard access was refused." });
    }
  };

  return (
    <Dialog open={skill !== null} onClose={onClose} label={skill ? `Use ${skill.name}` : "Use skill"}>
      {skill && (
        <div className="auth skill-runner">
          <h2 className="auth__title">{skill.name}</h2>
          {skill.description && <p className="auth__subtitle">{skill.description}</p>}
          <div className="skill-runner__grid">
            <div className="skill-runner__fields">
              {skill.variables.length === 0 && <p className="muted">This skill has no variables; it is used as written.</p>}
              {skill.variables.map((v, i) => (
                <div className="field" key={v}>
                  <label className="field__label" htmlFor={`skill-var-${i}`}>
                    {v}
                  </label>
                  {MULTILINE.test(v) ? (
                    <textarea
                      id={`skill-var-${i}`}
                      className="input input--area input--code"
                      rows={6}
                      autoFocus={i === 0}
                      value={values[v] ?? ""}
                      onChange={(e) => setValues({ ...values, [v]: e.target.value })}
                    />
                  ) : (
                    <input
                      id={`skill-var-${i}`}
                      className="input"
                      autoFocus={i === 0}
                      value={values[v] ?? ""}
                      onChange={(e) => setValues({ ...values, [v]: e.target.value })}
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="skill-runner__preview">
              <p className="field__label">Preview</p>
              <pre className="pv-selectable">{preview}</pre>
            </div>
          </div>
          {missing.length > 0 && <p className="field__hint">Not filled in yet: {missing.join(", ")}</p>}
          <div className="button-row">
            <Button variant="primary" icon={<MessageSquareShare size={15} strokeWidth={1.75} />} onClick={insert}>
              Insert into Chat
            </Button>
            <Button icon={<Copy size={14} strokeWidth={1.75} />} onClick={() => void copy()}>
              Copy
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
