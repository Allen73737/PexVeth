import { CreateSkillRequestSchema, type Skill } from "@pexveth/api-contracts";

/**
 * Skill files: a small, versioned JSON format for sharing skills between libraries.
 * Only the name, description and template travel; ids, use counts and dates stay local.
 */
export const SKILL_FILE_FORMAT = "pexveth.skills";
export const SKILL_FILE_VERSION = 1;
export const SKILL_FILE_MAX_BYTES = 1_000_000;
export const SKILL_FILE_MAX_SKILLS = 200;

export interface PortableSkill {
  name: string;
  description: string;
  template: string;
}

export function exportSkills(skills: Pick<Skill, "name" | "description" | "template">[], now = new Date()): string {
  return `${JSON.stringify(
    {
      format: SKILL_FILE_FORMAT,
      version: SKILL_FILE_VERSION,
      exportedAt: now.toISOString(),
      skills: skills.map(({ name, description, template }) => ({ name, description, template })),
    },
    null,
    2,
  )}\n`;
}

export function skillFileName(count: number, now = new Date()): string {
  return `pexveth-skills-${count}-${now.toISOString().slice(0, 10)}.json`;
}

export type ParsedSkillFile = { ok: true; skills: PortableSkill[]; invalid: number } | { ok: false; error: string };

/** Reads a skill file. Entries that fail validation are counted, not imported. */
export function parseSkillFile(text: string): ParsedSkillFile {
  if (new TextEncoder().encode(text).length > SKILL_FILE_MAX_BYTES) return { ok: false, error: "That file is larger than 1 MB, which is too big for a skill file." };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "That file isn't valid JSON." };
  }
  const file = raw as { format?: unknown; version?: unknown; skills?: unknown } | null;
  if (!file || typeof file !== "object" || file.format !== SKILL_FILE_FORMAT || typeof file.version !== "number" || !Array.isArray(file.skills)) {
    return { ok: false, error: "This isn't a PexVeth skill file (exported from Extensions → Skills)." };
  }
  if (file.version > SKILL_FILE_VERSION) return { ok: false, error: "This skill file was made by a newer version of PexVeth. Update the app to import it." };
  if (file.skills.length > SKILL_FILE_MAX_SKILLS) return { ok: false, error: `A skill file can hold at most ${SKILL_FILE_MAX_SKILLS} skills.` };
  const skills: PortableSkill[] = [];
  let invalid = 0;
  for (const entry of file.skills as unknown[]) {
    const parsed = CreateSkillRequestSchema.safeParse(entry);
    if (parsed.success) skills.push(parsed.data);
    else invalid++;
  }
  return { ok: true, skills, invalid };
}

export type ImportStep =
  | { kind: "add"; skill: PortableSkill }
  | { kind: "rename"; skill: PortableSkill; from: string }
  | { kind: "skip"; skill: PortableSkill };

/**
 * Decides what each incoming skill does. Exact copies (same name and template) are skipped;
 * a different skill with a taken name is added under a new name, so nothing is overwritten.
 */
export function planImport(incoming: PortableSkill[], existing: Pick<Skill, "name" | "template">[]): ImportStep[] {
  const byName = new Map(existing.map((s) => [s.name.toLowerCase(), s.template]));
  const steps: ImportStep[] = [];
  for (const skill of incoming) {
    const key = skill.name.toLowerCase();
    const current = byName.get(key);
    if (current === undefined) {
      byName.set(key, skill.template);
      steps.push({ kind: "add", skill });
    } else if (current === skill.template) {
      steps.push({ kind: "skip", skill });
    } else {
      const name = freeName(skill.name, byName);
      byName.set(name.toLowerCase(), skill.template);
      steps.push({ kind: "rename", skill: { ...skill, name }, from: skill.name });
    }
  }
  return steps;
}

function freeName(base: string, taken: Map<string, string>): string {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? " (imported)" : ` (imported ${n})`;
    const name = base.slice(0, 60 - suffix.length).trimEnd() + suffix;
    if (!taken.has(name.toLowerCase())) return name;
  }
}
