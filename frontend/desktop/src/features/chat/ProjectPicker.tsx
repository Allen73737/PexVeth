import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderKanban } from "lucide-react";
import { notify } from "../../stores/notifications";
import { listProjects, projectKeys } from "../projects/api";
import { chatKeys, updateConversation } from "./api";

/** Shows and changes which project a chat belongs to. The project's instructions apply to new replies. */
export function ProjectPicker({ conversationId, projectId }: { conversationId: string; projectId: string | null }) {
  const queryClient = useQueryClient();
  const projects = useQuery({ queryKey: projectKeys.list, queryFn: listProjects, staleTime: 60_000 });
  const move = useMutation({
    mutationFn: (next: string | null) => updateConversation(conversationId, { projectId: next }),
    onSuccess: async (c) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: chatKeys.detail(conversationId) }),
        queryClient.invalidateQueries({ queryKey: chatKeys.list }),
        queryClient.invalidateQueries({ queryKey: projectKeys.list }),
      ]);
      const name = projects.data?.find((p) => p.id === c.projectId)?.name;
      notify({ tone: "success", title: name ? `Moved to ${name}` : "Removed from project" });
    },
    onError: (err) => notify({ tone: "error", title: "Could not move the chat", description: err.message }),
  });

  if (!projects.data || (projects.data.length === 0 && !projectId)) return null;
  return (
    <label className="project-picker" title="Project: its instructions apply to replies in this chat">
      <FolderKanban size={14} strokeWidth={1.6} aria-hidden />
      <span className="sr-only">Project</span>
      <select
        value={projectId ?? ""}
        disabled={move.isPending}
        onChange={(e) => move.mutate(e.target.value || null)}
        aria-label="Project for this chat"
      >
        <option value="">No project</option>
        {projects.data.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );
}
