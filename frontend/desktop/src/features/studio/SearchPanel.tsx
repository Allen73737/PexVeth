import { useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { Spinner } from "@pexveth/shared-ui";
import { errorMessage, searchFiles, type SearchMatch } from "./native";
import { useStudio } from "./store";

/** Plain-text, case-insensitive search across the workspace (dependency and build folders skipped). */
export function SearchPanel() {
  const root = useStudio((s) => s.root)!;
  const [query, setQuery] = useState("");
  const [state, setState] = useState<{ status: "idle" | "busy" | "done" | "error"; results: SearchMatch[]; error?: string; query?: string }>({
    status: "idle",
    results: [],
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setState({ status: "busy", results: [] });
    try {
      setState({ status: "done", results: await searchFiles(root.path, q), query: q });
    } catch (err) {
      setState({ status: "error", results: [], error: errorMessage(err) });
    }
  };

  const grouped = state.results.reduce<Record<string, SearchMatch[]>>((acc, m) => {
    (acc[m.path] ??= []).push(m);
    return acc;
  }, {});

  return (
    <div className="studio-side__section">
      <div className="studio-side__head">
        <span className="studio-side__title">Search</span>
      </div>
      <form className="studio-search" onSubmit={(e) => void submit(e)} role="search">
        <Search size={14} strokeWidth={1.6} aria-hidden className="studio-search__icon" />
        <input
          className="input input--sm"
          aria-label="Search in files"
          placeholder="Search in files"
          value={query}
          maxLength={200}
          onChange={(e) => setQuery(e.target.value)}
        />
      </form>
      <div className="studio-search__results">
        {state.status === "busy" && <Spinner label="Searching" />}
        {state.status === "error" && (
          <p className="tree__status tree__status--error" role="alert">
            {state.error}
          </p>
        )}
        {state.status === "done" && (
          <p className="studio-search__summary" role="status">
            {state.results.length === 0
              ? `No matches for “${state.query}”.`
              : `${state.results.length}${state.results.length >= 500 ? "+" : ""} matches in ${Object.keys(grouped).length} files`}
          </p>
        )}
        {Object.entries(grouped).map(([path, matches]) => (
          <section key={path} className="studio-search__file">
            <h3 className="studio-search__path" title={path}>
              {path}
            </h3>
            <ul>
              {matches.map((m) => (
                <li key={m.line}>
                  <button type="button" className="studio-search__hit" onClick={() => void useStudio.getState().openFile(m.path, m.line)}>
                    <span className="studio-search__line">{m.line}</span>
                    <Highlighted text={m.text} query={state.query ?? ""} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const i = text.toLowerCase().indexOf(query.toLowerCase());
  if (!query || i < 0) return <span className="studio-search__text">{text}</span>;
  return (
    <span className="studio-search__text">
      {text.slice(0, i)}
      <mark>{text.slice(i, i + query.length)}</mark>
      {text.slice(i + query.length)}
    </span>
  );
}
