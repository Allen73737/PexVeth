import {
  API_PATHS,
  SkillListResponseSchema,
  SkillResponseSchema,
  type CreateSkillRequest,
  type UpdateSkillRequest,
} from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";

const path = (id: string) => API_PATHS.skill.replace(":skillId", encodeURIComponent(id));

export const skillKeys = { list: ["skills"] as const };

export async function listSkills() {
  return SkillListResponseSchema.parse(await sessionActions.request(API_PATHS.skills)).skills;
}

export async function createSkill(input: CreateSkillRequest) {
  return SkillResponseSchema.parse(await sessionActions.request(API_PATHS.skills, { method: "POST", body: input })).skill;
}

export async function updateSkill(id: string, patch: UpdateSkillRequest) {
  return SkillResponseSchema.parse(await sessionActions.request(path(id), { method: "PATCH", body: patch })).skill;
}

export async function deleteSkill(id: string) {
  await sessionActions.request<void>(path(id), { method: "DELETE" });
}

/** Starter skills, created in the user's library only when they ask for them. */
export const STARTER_SKILLS: CreateSkillRequest[] = [
  {
    name: "Code review",
    description: "Thorough review: bugs, security, readability, tests.",
    template:
      "Review this {{language}} code. List real problems first (bugs, security, data loss), then readability and missing tests. For each, quote the line and suggest a fix.\n\n```\n{{code}}\n```",
  },
  {
    name: "Explain like a senior engineer",
    description: "Clear explanation pitched at a chosen level.",
    template: "Explain {{topic}} to a {{audience}}. Start with the core idea in two sentences, then the details, then one concrete example.",
  },
  {
    name: "Write tests",
    description: "Unit tests for a function, including edge cases.",
    template:
      "Write {{framework}} tests for the code below. Cover the normal path, edge cases and error handling. Explain briefly what each test proves.\n\n```\n{{code}}\n```",
  },
  {
    name: "Commit message",
    description: "Conventional, specific commit message from a diff.",
    template: "Write a concise commit message (subject under 72 characters, then a short body explaining why) for this change:\n\n```diff\n{{diff}}\n```",
  },
  {
    name: "Product spec",
    description: "One-page spec for a feature idea.",
    template:
      "Write a one-page spec for: {{feature}}.\nAudience: {{audience}}.\nSections: problem, goals and non-goals, user stories, data model, API, edge cases, open questions.",
  },
];
