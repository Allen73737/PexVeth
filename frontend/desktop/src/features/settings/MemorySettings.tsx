import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import {
  API_PATHS,
  MemoryCategorySchema,
  UserMemoryListResponseSchema,
  UserMemoryResponseSchema,
  type MemoryCategory,
  type UserMemory,
} from "@pexveth/api-contracts";
import { Button, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions, useSession } from "../../stores/session";

const memKey = ["user-memories"] as const;

/** Settings → Memory: universal cross-model memory vault shared across every provider. */
export function MemorySettings() {
  const status = useSession((s) => s.status);
  const queryClient = useQueryClient();
  const [content, setContent] = useState("");
  const [category, setCategory] = useState<MemoryCategory>("preference");

  const list = useQuery({
    queryKey: memKey,
    queryFn: async () => UserMemoryListResponseSchema.parse(await sessionActions.request(API_PATHS.memories)).memories,
    enabled: status === "signed_in",
  });

  const add = useMutation({
    mutationFn: async () =>
      UserMemoryResponseSchema.parse(
        await sessionActions.request(API_PATHS.memories, {
          method: "POST",
          body: { category, content: content.trim(), enabled: true },
        }),
      ).memory,
    onSuccess: () => {
      setContent("");
      void queryClient.invalidateQueries({ queryKey: memKey });
      notify({ tone: "success", title: "Saved to Memory Vault" });
    },
    onError: (err) => notify({ tone: "error", title: "Could not save memory", description: err.message }),
  });

  const toggle = useMutation({
    mutationFn: (m: UserMemory) =>
      sessionActions.request(API_PATHS.memory.replace(":memoryId", encodeURIComponent(m.id)), {
        method: "PATCH",
        body: { enabled: !m.enabled },
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: memKey }),
  });

  const remove = useMutation({
    mutationFn: (id: string) =>
      sessionActions.request<void>(API_PATHS.memory.replace(":memoryId", encodeURIComponent(id)), {
        method: "DELETE",
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: memKey }),
  });

  if (status !== "signed_in") {
    return (
      <section>
        <h2 className="settings__title">Memory Vault</h2>
        <p className="muted">Sign in to manage your universal cross-model memory.</p>
      </section>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!content.trim() || add.isPending) return;
    add.mutate();
  };

  return (
    <section>
      <h2 className="settings__title">Memory Vault</h2>
      <p className="panel__hint">
        Facts, coding stack, style, and preferences stored here follow you across <strong>every</strong> model and provider — Groq, OpenRouter, Ollama, LM Studio, and more.
      </p>

      <form className="memory-form" onSubmit={submit}>
        <select className="input input--sm" aria-label="Memory category" value={category} onChange={(e) => setCategory(e.target.value as MemoryCategory)}>
          {MemoryCategorySchema.options.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <input
          className="input input--sm memory-form__input"
          maxLength={500}
          placeholder="e.g. Prefer TypeScript strict mode, concise answers, and Vitest tests."
          value={content}
          onChange={(e) => setContent(e.target.value)}
        />
        <Button type="submit" size="sm" variant="primary" icon={<Plus size={14} />} disabled={!content.trim() || add.isPending}>
          Add
        </Button>
      </form>

      {list.isPending ? (
        <Spinner label="Loading memories" />
      ) : list.isError ? (
        <p className="callout callout--error">{list.error.message}</p>
      ) : list.data.length === 0 ? (
        <p className="muted">No memories yet. Add preferences or facts you want every model to remember.</p>
      ) : (
        <ul className="memory-list">
          {list.data.map((m) => (
            <li key={m.id} className="memory-item" data-disabled={!m.enabled || undefined}>
              <input type="checkbox" aria-label={`Enable memory: ${m.content}`} checked={m.enabled} onChange={() => toggle.mutate(m)} />
              <span className="badge">{m.category}</span>
              <span className="memory-item__text pv-selectable">{m.content}</span>
              <IconButton label="Delete memory" onClick={() => remove.mutate(m.id)}>
                <Trash2 size={14} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
