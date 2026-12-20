import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { Button, IconButton, Spinner } from "@pexveth/shared-ui";
import { DiffView } from "./GitPanel";
import { basename, errorMessage, GIT_LOG_PAGE, gitLog, gitShow } from "./native";
import { useStudio } from "./store";

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The branch's commits, or only those of the open file. Choosing one shows what it changed. */
export function GitHistory({ root, branch }: { root: string; branch: string | null }) {
  const revision = useStudio((s) => s.revision);
  const active = useStudio((s) => s.activePath);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<string | null>(null);
  const [commit, setCommit] = useState<string | null>(null);
  const log = useInfiniteQuery({
    queryKey: ["studio", "git", root, "log", branch, file, revision],
    queryFn: ({ pageParam }) => gitLog(root, pageParam, file),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.length < GIT_LOG_PAGE ? undefined : all.length * GIT_LOG_PAGE),
    enabled: open,
    retry: false,
  });
  const shown = useQuery({ queryKey: ["studio", "git-show", root, commit], queryFn: () => gitShow(root, commit!), enabled: !!commit, staleTime: Infinity, retry: false });
  const commits = log.data?.pages.flat() ?? [];

  return (
    <section className="git__group git__history" aria-label="History">
      <div className="git__group-head">
        <button type="button" className="git__history-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />} History
        </button>
        {open && file && (
          <span className="git__history-file">
            {basename(file)}
            <IconButton label="Show the whole history" onClick={() => setFile(null)}>
              <X size={12} />
            </IconButton>
          </span>
        )}
        {open && !file && active && (
          <Button size="sm" variant="ghost" onClick={() => setFile(active)}>
            Only {basename(active)}
          </Button>
        )}
      </div>
      {open &&
        (log.isPending ? (
          <Spinner label="Reading history" />
        ) : log.isError ? (
          <p className="tree__status tree__status--error" role="alert">
            {errorMessage(log.error)}
          </p>
        ) : commits.length === 0 ? (
          <p className="tree__status">No commits yet.</p>
        ) : (
          <>
            <ol className="git__log">
              {commits.map((c) => (
                <li key={c.hash}>
                  <button type="button" className="git__log-item" aria-expanded={commit === c.hash} onClick={() => setCommit(commit === c.hash ? null : c.hash)}>
                    <span className="git__log-subject">{c.subject}</span>{" "}
                    <span className="git__log-meta">
                      {c.hash.slice(0, 7)} · {c.author} · {when.format(new Date(c.date))}
                      {c.refs && <span className="git__log-refs"> · {c.refs}</span>}
                    </span>
                  </button>
                  {commit === c.hash &&
                    (shown.isPending ? (
                      <Spinner label="Reading the commit" />
                    ) : shown.isError ? (
                      <p className="tree__status tree__status--error" role="alert">
                        {errorMessage(shown.error)}
                      </p>
                    ) : (
                      <DiffView text={shown.data} />
                    ))}
                </li>
              ))}
            </ol>
            {log.hasNextPage && (
              <Button size="sm" variant="ghost" disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
                {log.isFetchingNextPage ? "Loading…" : "Older commits"}
              </Button>
            )}
          </>
        ))}
    </section>
  );
}
