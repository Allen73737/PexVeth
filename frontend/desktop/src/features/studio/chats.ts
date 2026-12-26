/** Earlier talks with Studio's assistant, per folder. They hold code, so they stay on this PC. */
import type { AssistantMessage, ProposalDecision } from "./assistant-store";

export interface SavedChat {
  id: string;
  root: string;
  title: string;
  at: number;
  messages: AssistantMessage[];
  decisions: Record<string, ProposalDecision>;
}
const KEPT = 30;

const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("Could not read earlier chats."));
  });

let opened: Promise<IDBDatabase> | null = null;
async function table(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  opened ??= (() => {
    const r = indexedDB.open("pexveth-studio", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("chats", { keyPath: "id" }).createIndex("root", "root");
    return done(r);
  })();
  opened.catch(() => (opened = null));
  return (await opened).transaction("chats", mode).objectStore("chats");
}

/** Newest first. */
export async function listChats(root: string): Promise<SavedChat[]> {
  const all = (await done((await table("readonly")).index("root").getAll(root))) as SavedChat[];
  return all.sort((a, b) => b.at - a.at);
}
export async function saveChat(chat: SavedChat): Promise<void> {
  await done((await table("readwrite")).put(chat));
  for (const old of (await listChats(chat.root)).slice(KEPT)) await removeChat(old.id);
}
export async function removeChat(id: string): Promise<void> {
  await done((await table("readwrite")).delete(id));
}
