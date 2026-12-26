/**
 * Update checks against the project's GitHub releases (read-only, anonymous). A release build can also
 * install a signed update itself (D-043); any other build links to the release page.
 */
import { invoke } from "@tauri-apps/api/core";
import { isNative } from "./native";

export const RELEASES_PAGE = "https://github.com/Allen73737/PexVeth/releases";
const LATEST_API = "https://api.github.com/repos/Allen73737/PexVeth/releases/latest";

/** Whether this build can update itself, and the version ready to install. */
export const checkSigned = () => invoke<{ supported: boolean; version: string | null }>("update_check");
/** Downloads, checks the signature and runs the installer, which closes PexVeth and opens it again. */
export async function installUpdate(onProgress: (percent: number) => void): Promise<void> {
  const { listen } = await import("@tauri-apps/api/event");
  const off = await listen<number>("update-progress", (e) => onProgress(e.payload));
  try {
    await invoke("update_install");
  } finally {
    off();
  }
}

export interface ReleaseInfo {
  version: string;
  name: string;
  notes: string;
  url: string;
  publishedAt: string | null;
}

export type UpdateCheck =
  | { status: "update"; current: string; latest: ReleaseInfo }
  | { status: "current"; current: string; latest: ReleaseInfo }
  | { status: "none"; current: string };

/** Parse "v1.2.3" / "1.2.3-beta.1" into comparable parts; null if it is not a version. */
export function parseVersion(v: string): { nums: [number, number, number]; pre: string | null } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null };
}

/** Semver precedence: >0 when a is newer than b. A pre-release is older than its release. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) if (pa.nums[i] !== pb.nums[i]) return pa.nums[i]! - pb.nums[i]!;
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1;
  if (pb.pre === null) return -1;
  return pa.pre.localeCompare(pb.pre, undefined, { numeric: true });
}

export async function checkForUpdates(current: string, fetchImpl: typeof fetch = fetch): Promise<UpdateCheck> {
  const res = await fetchImpl(LATEST_API, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) return { status: "none", current };
  if (res.status === 403 || res.status === 429) throw new Error("GitHub rate limit reached. Try again in a few minutes.");
  if (!res.ok) throw new Error(`GitHub returned HTTP ${res.status}`);
  const body = (await res.json()) as { tag_name?: string; name?: string; body?: string; html_url?: string; published_at?: string };
  if (!body.tag_name || !parseVersion(body.tag_name)) return { status: "none", current };
  const latest: ReleaseInfo = {
    version: body.tag_name.replace(/^v/, ""),
    name: body.name || body.tag_name,
    notes: body.body ?? "",
    url: body.html_url?.startsWith(RELEASES_PAGE) ? body.html_url : RELEASES_PAGE,
    publishedAt: body.published_at ?? null,
  };
  return { status: compareVersions(latest.version, current) > 0 ? "update" : "current", current, latest };
}

/** Open a release page: the system browser in the desktop app, a new tab in the browser preview. */
export async function openReleasePage(url: string): Promise<void> {
  if (isNative()) await invoke("open_release_page", { url });
  else window.open(url, "_blank", "noopener,noreferrer");
}
