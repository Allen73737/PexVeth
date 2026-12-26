import { create } from "zustand";
import { persist } from "zustand/middleware";

/** The user's limits on agents using this PC. Mirrors `Limits` in src-tauri/src/computer_rules.rs, which enforces them. */
export interface Limits {
  askEveryStep: boolean;
  /** Programs agents may use, by executable name. Null means any that isn't off limits. */
  only: string[] | null;
}
export const useLimits = create<Limits>()(persist((): Limits => ({ askEveryStep: false, only: null }), { name: "pv.agent-limits" }));
