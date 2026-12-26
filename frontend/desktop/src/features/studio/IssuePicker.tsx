import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleDot, X } from "lucide-react";
import type { GitHubIssue } from "@pexveth/api-contracts";
import { Button, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { listIssues, readIssue, taskFromIssue } from "./github";
import { errorMessage } from "./native";

/** Turns an open GitHub issue into the agents' task. */
export function IssuePicker({ repo, onPick }: { repo: string; onPick: (task: string, issue: GitHubIssue) => void }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [reading, setReading] = useState<number | null>(null);
  const issues = useQuery({ queryKey: ["studio", "issues", repo], queryFn: () => listIssues(repo), enabled: open, staleTime: 60_000 });
  const pick = async (issue: GitHubIssue) => {
    setReading(issue.number);
    try {
      onPick(taskFromIssue(await readIssue(repo, issue.number)), issue);
      setOpen(false);
    } catch (err) {
      notify({ tone: "error", title: `Couldn't read #${issue.number}`, description: errorMessage(err) });
    } finally {
      setReading(null);
    }
  };
  if (!open) {
    return (
      <Button size="sm" variant="ghost" icon={<CircleDot size={13} />} onClick={() => setOpen(true)}>
        Start from a GitHub issue
      </Button>
    );
  }
  const shown = (issues.data ?? []).filter((i) => `#${i.number} ${i.title} ${i.labels.join(" ")}`.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <div className="issues" role="group" aria-label={`Open issues in ${repo}`}>
      <div className="issues__head">
        <input className="input input--sm" type="search" aria-label="Find an issue" placeholder={`Issues in ${repo}`} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <IconButton label="Close issues" onClick={() => setOpen(false)}>
          <X size={13} />
        </IconButton>
      </div>
      {issues.isPending ? (
        <Spinner label="Loading issues" />
      ) : issues.isError ? (
        <p className="auth__error">{issues.error.message}</p>
      ) : shown.length === 0 ? (
        <p className="muted">{issues.data.length ? "No issue matches." : "No open issues."}</p>
      ) : (
        <ul>
          {shown.slice(0, 50).map((i) => (
            <li key={i.number}>
              <button type="button" disabled={reading !== null} onClick={() => void pick(i)}>
                <span>
                  #{i.number} {i.title}
                </span>
                <span className="muted">{reading === i.number ? "Reading…" : [i.author, ...i.labels].join(" · ")}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
