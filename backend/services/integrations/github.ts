import type { GitHubIssue, GitHubIssueDetail, OpenPullRequestSchema } from "@pexveth/api-contracts";
import type { z } from "zod";
import { AppError } from "../../core/errors";

const API = "https://api.github.com";
const TIMEOUT_MS = 20_000;
const BODY_CHARS = 20_000;
const COMMENT_CHARS = 4_000;

interface WireIssue {
  number: number;
  title: string;
  body?: string | null;
  user?: { login?: string } | null;
  labels?: ({ name?: string } | string)[];
  comments?: number;
  html_url: string;
  updated_at: string;
  pull_request?: unknown;
}

const toIssue = (i: WireIssue): GitHubIssue => ({
  number: i.number,
  title: i.title,
  author: i.user?.login ?? "ghost",
  labels: (i.labels ?? []).map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter(Boolean),
  comments: i.comments ?? 0,
  url: i.html_url,
  updatedAt: i.updated_at,
});

/** The few GitHub calls PexVeth makes, with the user's own token (D-048). It never merges, closes or comments. */
export class GitHubClient {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** The account's name, which also proves that the token works. */
  async login(): Promise<string> {
    return (await this.call<{ login: string }>("GET", "/user")).login;
  }

  /** Open issues, most recently active first. GitHub lists pull requests among them; those are left out. */
  async issues(repo: string): Promise<GitHubIssue[]> {
    return (await this.call<WireIssue[]>("GET", `/repos/${repo}/issues?state=open&sort=updated&per_page=100`)).filter((i) => !i.pull_request).map(toIssue);
  }

  async issue(repo: string, number: number): Promise<GitHubIssueDetail> {
    const [issue, comments] = await Promise.all([
      this.call<WireIssue>("GET", `/repos/${repo}/issues/${number}`),
      this.call<{ user?: { login?: string } | null; body?: string | null }[]>("GET", `/repos/${repo}/issues/${number}/comments?per_page=30`),
    ]);
    return {
      ...toIssue(issue),
      body: (issue.body ?? "").slice(0, BODY_CHARS),
      thread: comments.map((c) => ({ author: c.user?.login ?? "ghost", body: (c.body ?? "").slice(0, COMMENT_CHARS) })),
    };
  }

  async openPullRequest(input: z.output<typeof OpenPullRequestSchema>): Promise<{ number: number; url: string }> {
    const { default_branch: base } = await this.call<{ default_branch: string }>("GET", `/repos/${input.repo}`);
    const { number, html_url } = await this.call<{ number: number; html_url: string }>("POST", `/repos/${input.repo}/pulls`, { title: input.title, body: input.body, head: input.head, base, draft: input.draft });
    return { number, url: html_url };
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: object): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${API}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "PexVeth", ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new AppError("upstream_error", "Could not reach GitHub.");
    }
    if (res.ok) return (await res.json()) as T;
    const said = (await res.json().catch(() => null)) as { message?: string; errors?: { message?: string }[] } | null;
    const reason = said?.errors?.map((e) => e.message).filter(Boolean).join(" ") || said?.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new AppError("upstream_error", "GitHub didn't accept the token. It may have expired; connect GitHub again in Integrations.");
    if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") throw new AppError("rate_limited", "GitHub's hourly limit is reached. Try again later.");
    // GitHub answers 404 for a repository the token can't see, so as not to reveal it.
    if (res.status === 403 || res.status === 404) throw new AppError("not_found", `GitHub says this isn't available to the connected token (${reason}). Check that the token includes this repository, with Issues, Contents and Pull requests allowed.`);
    throw new AppError("upstream_error", `GitHub refused: ${reason.slice(0, 400)}`);
  }
}
