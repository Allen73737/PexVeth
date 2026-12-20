import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Project } from "@pexveth/api-contracts";
import { notify } from "../../stores/notifications";
import { listEmbeddingModels, projectKeys, updateProject } from "./api";

/** Chooses the model that indexes a project's files for search by meaning (D-028). */
export function Meaning({ project }: { project: Project }) {
  const queryClient = useQueryClient();
  const models = useQuery({ queryKey: ["models", "embeddings"], queryFn: listEmbeddingModels, staleTime: 5 * 60_000 });
  const save = useMutation({
    mutationFn: (embeddingModel: string | null) => updateProject(project.id, { embeddingModel }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: projectKeys.list }),
    onError: (err) => notify({ tone: "error", title: "Could not change it", description: err.message }),
  });
  const chosen = models.data?.find((m) => m.ref === project.embeddingModel);
  return (
    <div className="field">
      <label className="field__label" htmlFor="project-meaning">
        Search files by meaning
      </label>
      <select id="project-meaning" className="input" value={project.embeddingModel ?? ""} disabled={save.isPending} onChange={(e) => save.mutate(e.target.value || null)}>
        <option value="">Off: match words only</option>
        {project.embeddingModel && !chosen && <option value={project.embeddingModel}>{project.embeddingModel} (not available now)</option>}
        {models.data?.map((m) => (
          <option key={m.ref} value={m.ref}>
            {m.displayName} · {m.providerName} ({m.locality === "local" ? "on this PC" : m.freeTier ? "free" : "paid"})
          </option>
        ))}
      </select>
      <small className="field__hint">
        {models.data?.length === 0
          ? "No embedding model is available. Ollama's nomic-embed-text runs on this PC for free."
          : chosen && chosen.locality === "cloud"
            ? `Your files are sent to ${chosen.providerName} to be indexed, once, and each question when you ask it.`
            : "Finds the right part of a file even when your question uses other words. Files are indexed the first time you ask."}
      </small>
    </div>
  );
}
