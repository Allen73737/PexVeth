import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Eraser } from "lucide-react";
import {
  ACTIVITY_MIN_KEEP_DAYS,
  API_PATHS,
  ClearActivityResponseSchema,
  CompactStorageResponseSchema,
  StorageReportSchema,
  type StorageCategory,
} from "@pexveth/api-contracts";
import { Button, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";

const KEY = ["storage"];

const LABELS: Record<StorageCategory, { name: string; about: string; unit: Unit }> = {
  chats: { name: "Chats", about: "Conversations and their messages", unit: ["item", "items"] },
  images: { name: "Images in chats", about: "Pictures you attached or made", unit: ["image", "images"] },
  agents: { name: "Agents", about: "Agents with their memories, notes and reminders", unit: ["item", "items"] },
  projects: { name: "Projects", about: "Project files and notes", unit: ["item", "items"] },
  meaning: { name: "Search by meaning", about: "Index that finds project files by meaning", unit: ["piece", "pieces"] },
  memories: { name: "Memories", about: "What PexVeth remembers about you", unit: ["memory", "memories"] },
  apiLog: { name: "API request log", about: "One row per request to your API keys. Usage numbers come from it", unit: ["request", "requests"] },
  activity: { name: "Activity log", about: "Sign-ins, approvals and other security events", unit: ["entry", "entries"] },
  other: { name: "Everything else", about: "Skills, connections, MCP servers, aliases, keys and sync records", unit: ["item", "items"] },
};

const KEEP_CHOICES = [30, 90, 365] as const;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

type Unit = readonly [one: string, many: string];
const plural = (n: number, [one, many]: Unit) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** What uses space on this PC, compacting the database, and clearing old activity (D-030). */
export function StorageSettings() {
  const queryClient = useQueryClient();
  const report = useQuery({ queryKey: KEY, queryFn: async () => StorageReportSchema.parse(await sessionActions.request(API_PATHS.storage)) });
  const [keepDays, setKeepDays] = useState<number>(90);
  const [confirming, setConfirming] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });
  const failed = (title: string) => (err: Error) => notify({ tone: "error", title, description: err.message });

  const compact = useMutation({
    mutationFn: async () => CompactStorageResponseSchema.parse(await sessionActions.request(API_PATHS.storageCompact, { method: "POST" })),
    onSuccess: (r) => {
      const saved = r.beforeBytes != null && r.afterBytes != null ? r.beforeBytes - r.afterBytes : null;
      notify({
        tone: "success",
        title: "Database compacted",
        description:
          saved == null
            ? "Done."
            : saved > 0
              ? `Data went from ${formatBytes(r.beforeBytes!)} to ${formatBytes(r.afterBytes!)}, ${formatBytes(saved)} given back to Windows.`
              : "There was no free space to give back.",
      });
      return refresh();
    },
    onError: failed("Couldn't compact the database"),
  });

  const clear = useMutation({
    mutationFn: async (days: number) =>
      ClearActivityResponseSchema.parse(await sessionActions.request(API_PATHS.storageAuditClear, { method: "POST", body: { olderThanDays: days } })),
    onSuccess: (r) => {
      setConfirming(false);
      notify({ tone: "success", title: "Activity cleared", description: r.removed ? `${plural(r.removed, ["entry", "entries"])} removed.` : "Nothing was that old." });
      return refresh();
    },
    onError: failed("Couldn't clear activity"),
  });

  if (report.isPending) return <Section><Spinner label="Measuring storage" /></Section>;
  if (report.isError) return <Section><p className="callout callout--error">{report.error.message}</p></Section>;

  const r = report.data;
  const total = r.usage.reduce((t, u) => t + u.bytes, 0);
  const biggest = Math.max(1, ...r.usage.map((u) => u.bytes));
  const sorted = [...r.usage].sort((a, b) => b.bytes - a.bytes);

  return (
    <Section>
      {r.diskBytes != null && (
        <p className="storage__total">
          <strong>{formatBytes(r.diskBytes)}</strong> on this PC for PexVeth's database, every account included.
          {r.logBytes != null && (
            <span className="muted">
              {" "}
              {formatBytes(r.logBytes)} of that is the database's working log, which is reused rather than grown and stays under about 80 MB.
            </span>
          )}
        </p>
      )}
      <h3 className="panel__title">Your account · about {formatBytes(total)}</h3>
      <ul className="storage__list" aria-label="What uses space">
        {sorted.map((u) => {
          const label = LABELS[u.category];
          return (
            <li key={u.category} className="storage__row">
              <div className="storage__head">
                <span className="storage__name">{label.name}</span>
                <span className="storage__size">{formatBytes(u.bytes)}</span>
              </div>
              <div className="storage__bar" aria-hidden>
                <span style={{ width: `${u.bytes ? Math.max(1, (u.bytes / biggest) * 100) : 0}%` }} />
              </div>
              <small className="muted">
                {label.about} · {plural(u.items, label.unit)}
              </small>
            </li>
          );
        })}
      </ul>
      <p className="field__hint">Sizes are what the rows take inside the database, compression included. The folder also holds indexes and free space.</p>

      {r.available ? (
        <>
          <div className="hub__panel storage__action">
            <h3 className="panel__title">Compact the database</h3>
            <p className="muted">
              Deleted chats and projects leave free space that PexVeth reuses but Windows can't. Compacting rewrites the database so that space goes back to Windows. PexVeth pauses for a
              moment while it runs.
            </p>
            <Button icon={<Archive size={14} />} disabled={compact.isPending} onClick={() => compact.mutate()}>
              {compact.isPending ? "Compacting…" : "Compact now"}
            </Button>
          </div>

          <div className="hub__panel storage__action">
            <h3 className="panel__title">Clear old activity</h3>
            <p className="muted">
              The activity log only ever grows. Clearing removes your entries older than the age you choose. The last {ACTIVITY_MIN_KEEP_DAYS} days always stay, so recent sign-ins and
              approvals can still be checked.
              {r.oldestActivity && ` Oldest entry: ${new Date(r.oldestActivity).toLocaleDateString()}.`}
            </p>
            <div className="button-row">
              <div className="segmented" role="radiogroup" aria-label="Keep activity from the last">
                {KEEP_CHOICES.map((d) => (
                  <button
                    key={d}
                    type="button"
                    role="radio"
                    aria-checked={keepDays === d}
                    className="segmented__option"
                    onClick={() => {
                      setKeepDays(d);
                      setConfirming(false);
                    }}
                  >
                    {d === 365 ? "1 year" : `${d} days`}
                  </button>
                ))}
              </div>
              {confirming ? (
                <>
                  <Button variant="danger" disabled={clear.isPending} onClick={() => clear.mutate(keepDays)}>
                    {clear.isPending ? "Clearing…" : "Yes, remove them"}
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirming(false)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button icon={<Eraser size={14} />} onClick={() => setConfirming(true)}>
                  Clear older entries
                </Button>
              )}
            </div>
            {confirming && (
              <p className="auth__error" role="alert">
                Entries older than {keepDays === 365 ? "1 year" : `${keepDays} days`} will be removed for good.
              </p>
            )}
          </div>
        </>
      ) : (
        <p className="muted">Compacting and clearing activity work in the PexVeth desktop app.</p>
      )}
    </Section>
  );
}

function Section({ children }: { children: ReactNode }) {
  return (
    <section>
      <h2 className="settings__title">Storage</h2>
      {children}
    </section>
  );
}
