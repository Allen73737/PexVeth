import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownToLine, ArrowUpFromLine, RefreshCw } from "lucide-react";
import { Button, IconButton } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { errorMessage, gitFetch, gitPull, gitPush, gitRemote } from "./native";
import { useStudio } from "./store";

type Busy = "fetch" | "pull" | "push" | null;

/** Fetch, pull and push for the current branch (D-039). Every one waits for a click, and none is ever forced. */
export function RemoteBar({ root, branch, revision }: { root: string; branch: string | null; revision: number }) {
  const queryClient = useQueryClient();
  const key = ["studio", "git", root, "remote"];
  const remote = useQuery({ queryKey: [...key, branch, revision], queryFn: () => gitRemote(root), retry: false });
  const [busy, setBusy] = useState<Busy>(null);

  const go = async (kind: Exclude<Busy, null>, work: () => Promise<void>, done: string) => {
    setBusy(kind);
    try {
      await work();
      notify({ tone: "success", title: done });
    } catch (err) {
      notify({ tone: "error", title: kind === "push" ? "Couldn't push" : kind === "pull" ? "Couldn't pull" : "Couldn't check the remote", description: errorMessage(err) });
    } finally {
      setBusy(null);
      // Files may have changed under open tabs and the tree.
      if (kind === "pull") useStudio.getState().touch();
      await queryClient.invalidateQueries({ queryKey: ["studio", "git", root] });
    }
  };

  const r = remote.data;
  if (!r) return null;
  if (!r.name) return <p className="tree__status">No remote yet. Add one in the terminal: git remote add origin &lt;address&gt;</p>;
  const both = r.ahead > 0 && r.behind > 0;
  const state = !r.upstream ? `Not on ${r.name} yet` : both ? `${r.ahead} to push, ${r.behind} to pull` : r.ahead ? `${r.ahead} to push` : r.behind ? `${r.behind} to pull` : `Up to date with ${r.upstream}`;
  return (
    <div className="git__remote" role="group" aria-label="Remote">
      <span className="git__remote-state" title={r.url ?? undefined}>
        {state}
      </span>
      <IconButton label={`Check ${r.name} for new commits`} disabled={!!busy} onClick={() => void go("fetch", () => gitFetch(root), "Checked the remote")}>
        <RefreshCw size={13} strokeWidth={1.7} />
      </IconButton>
      {r.behind > 0 && (
        <Button size="sm" icon={<ArrowDownToLine size={13} />} disabled={!!busy} onClick={() => void go("pull", () => gitPull(root, both), both ? "Merged the remote's commits" : "Pulled")}>
          {busy === "pull" ? "Pulling…" : both ? "Pull and merge" : "Pull"}
        </Button>
      )}
      {branch && (r.ahead > 0 || !r.upstream) && (
        <Button size="sm" icon={<ArrowUpFromLine size={13} />} disabled={!!busy || both} title={both ? "Pull first" : undefined} onClick={() => void go("push", () => gitPush(root), r.upstream ? "Pushed" : `Pushed ${branch} to ${r.name}`)}>
          {busy === "push" ? "Pushing…" : r.upstream ? "Push" : "Publish branch"}
        </Button>
      )}
    </div>
  );
}
