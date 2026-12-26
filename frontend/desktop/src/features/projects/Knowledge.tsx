import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, StickyNote, Trash2, Upload } from "lucide-react";
import { PROJECT_DOCUMENT_MAX_CHARS, PROJECT_DOCUMENTS_MAX } from "@pexveth/api-contracts";
import { Button, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { readAttachment } from "../chat/attachments";
import { addProjectDocument, deleteProjectDocument, listProjectDocuments, projectKeys } from "./api";

const size = (chars: number) => (chars < 1000 ? `${chars} chars` : `${(chars / 1000).toFixed(chars < 10_000 ? 1 : 0)}k chars`);

/** Project files and notes. Relevant excerpts are added to every chat in the project. */
export function Knowledge({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const docs = useQuery({ queryKey: projectKeys.documents(projectId), queryFn: () => listProjectDocuments(projectId) });
  const picker = useRef<HTMLInputElement>(null);
  const [noteName, setNoteName] = useState("");
  const [noteText, setNoteText] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: projectKeys.documents(projectId) });

  const upload = async (files: FileList | null) => {
    for (const file of Array.from(files ?? [])) {
      try {
        const a = await readAttachment(file, PROJECT_DOCUMENT_MAX_CHARS);
        await addProjectDocument(projectId, { kind: "file", name: a.name, content: a.text });
        notify({ tone: "success", title: `Added ${a.name}` });
      } catch (err) {
        notify({ tone: "warning", title: `Could not add ${file.name}`, description: err instanceof Error ? err.message : String(err) });
      }
    }
    if (picker.current) picker.current.value = "";
    await refresh();
  };

  const addNote = useMutation({
    mutationFn: () => addProjectDocument(projectId, { kind: "note", name: noteName.trim() || "Note", content: noteText }),
    onSuccess: async () => {
      setNoteName("");
      setNoteText("");
      await refresh();
    },
    onError: (err) => notify({ tone: "error", title: "Could not save the note", description: err.message }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteProjectDocument(projectId, id),
    onSuccess: async () => {
      setConfirm(null);
      await refresh();
    },
    onError: (err) => notify({ tone: "error", title: "Could not delete", description: err.message }),
  });

  const submitNote = (e: FormEvent) => {
    e.preventDefault();
    if (noteText.trim()) addNote.mutate();
  };

  const count = docs.data?.length ?? 0;
  return (
    <section className="hub__panel knowledge" aria-labelledby="project-knowledge">
      <div className="hub__panel-head">
        <div>
          <h2 id="project-knowledge" className="settings__subtitle">
            Files and notes
          </h2>
          <p className="muted knowledge__lede">
            When you chat in this project, the parts of these files that match your question are added to the model's context,
            and notes are always included. Matching is by keywords unless you turn on search by meaning above.
          </p>
        </div>
        <input ref={picker} type="file" multiple hidden onChange={(e) => void upload(e.target.files)} />
        <Button icon={<Upload size={15} strokeWidth={1.75} />} disabled={count >= PROJECT_DOCUMENTS_MAX} onClick={() => picker.current?.click()}>
          Add files
        </Button>
      </div>

      <form className="knowledge__note" onSubmit={submitNote}>
        <input className="input" placeholder="Note title (optional)" aria-label="Note title" maxLength={200} value={noteName} onChange={(e) => setNoteName(e.target.value)} />
        <textarea
          className="input input--area"
          rows={2}
          placeholder="Add a note the assistant should always know, e.g. “Amounts are stored in cents.”"
          aria-label="Note"
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
        />
        <Button type="submit" size="sm" disabled={!noteText.trim() || addNote.isPending}>
          Add note
        </Button>
      </form>

      {docs.isPending ? (
        <Spinner label="Loading files" />
      ) : docs.isError ? (
        <p className="callout callout--error">{docs.error.message}</p>
      ) : count === 0 ? (
        <p className="muted">No files or notes yet. Add specs, code, meeting notes, PDFs, or Word, Excel and PowerPoint files.</p>
      ) : (
        <ul className="knowledge__list" aria-label="Project files and notes">
          {docs.data.map((d) => (
            <li key={d.id} className="knowledge__item">
              {d.kind === "note" ? <StickyNote size={16} strokeWidth={1.6} aria-hidden /> : <FileText size={16} strokeWidth={1.6} aria-hidden />}
              <div className="knowledge__body">
                <span className="knowledge__name">{d.name}</span>
                <span className="knowledge__preview">{d.preview}</span>
              </div>
              <span className="muted knowledge__size">{d.kind === "note" ? "note" : size(d.size)}</span>
              {confirm === d.id ? (
                <Button size="sm" variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(d.id)}>
                  Delete
                </Button>
              ) : (
                <IconButton label={`Delete ${d.name}`} onClick={() => setConfirm(d.id)}>
                  <Trash2 size={14} strokeWidth={1.6} />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="muted knowledge__foot">
        {count} of {PROJECT_DOCUMENTS_MAX} · up to {PROJECT_DOCUMENT_MAX_CHARS / 1000}k characters of text each
      </p>
    </section>
  );
}
