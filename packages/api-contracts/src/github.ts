/** Issues to work on, and pull requests from the result (D-048). */
import { z } from "zod";

export const GitHubRepoSchema = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/, "Must look like owner/name");

/** `owner/name` from a Git remote's address, or null when it isn't on github.com. */
export function githubRepoOf(url: string | null | undefined): string | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(url?.trim() ?? "");
  return m && GitHubRepoSchema.safeParse(m[1]).success ? m[1]! : null;
}

export const GitHubIssueSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  author: z.string(),
  labels: z.array(z.string()),
  comments: z.number().int(),
  url: z.string(),
  updatedAt: z.string(),
});
export type GitHubIssue = z.infer<typeof GitHubIssueSchema>;
export const GitHubIssueListResponseSchema = z.object({ issues: z.array(GitHubIssueSchema) });
export const GitHubIssueDetailSchema = GitHubIssueSchema.extend({ body: z.string(), thread: z.array(z.object({ author: z.string(), body: z.string() })) });
export type GitHubIssueDetail = z.infer<typeof GitHubIssueDetailSchema>;
export const GitHubIssueResponseSchema = z.object({ issue: GitHubIssueDetailSchema });

export const OpenPullRequestSchema = z.object({
  repo: GitHubRepoSchema,
  /** The branch with the work, already pushed. */
  head: z.string().min(1).max(250),
  title: z.string().trim().min(1, "Give it a title").max(250),
  body: z.string().max(60_000).default(""),
  draft: z.boolean().default(true),
});
export type OpenPullRequest = z.input<typeof OpenPullRequestSchema>;
export const PullRequestResponseSchema = z.object({ number: z.number().int(), url: z.string() });
