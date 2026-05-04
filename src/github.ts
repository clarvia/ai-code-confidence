// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 AI Code Confidence contributors

import { API_VERSION, GITHUB_API, USER_AGENT } from "./constants.js";
import type {
  AddLabelsParams,
  CreateCheckRunParams,
  CreateCommentParams,
  GitHubComment,
  GitHubCommit,
  GitHubFileContent,
  PullRequestFile,
  UpdateCommentParams,
} from "./types.js";

/**
 * Minimal GitHub API client for the operations the bot needs.
 * Stateless — takes an installation token per-request.
 */
export class GitHubClient {
  constructor(private token: string) {}

  /** List commits on a pull request. */
  async listPRCommits(owner: string, repo: string, prNumber: number): Promise<GitHubCommit[]> {
    const commits: GitHubCommit[] = [];
    let page = 1;

    // Paginate — PRs can have many commits
    while (true) {
      const response = await this.request<GitHubCommit[]>(
        `/repos/${owner}/${repo}/pulls/${prNumber}/commits?per_page=100&page=${page}`,
      );
      commits.push(...response);
      if (response.length < 100) break;
      page++;
    }

    return commits;
  }

  /** Get a file's content from a repo at a given ref. Returns null if not found. */
  async getFileContent(
    owner: string,
    repo: string,
    path: string,
    ref?: string,
  ): Promise<GitHubFileContent | null> {
    const query = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    try {
      return await this.request<GitHubFileContent>(
        `/repos/${owner}/${repo}/contents/${path}${query}`,
      );
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  /** Create a check run on a commit. */
  async createCheckRun(params: CreateCheckRunParams): Promise<void> {
    await this.request(`/repos/${params.owner}/${params.repo}/check-runs`, {
      method: "POST",
      body: {
        name: params.name,
        head_sha: params.head_sha,
        status: params.status,
        conclusion: params.conclusion,
        output: params.output,
      },
    });
  }

  /** Post a comment on a PR (issue endpoint). */
  async createComment(params: CreateCommentParams): Promise<void> {
    await this.request(
      `/repos/${params.owner}/${params.repo}/issues/${params.issue_number}/comments`,
      { method: "POST", body: { body: params.body } },
    );
  }

  /** List comments on a PR (issue endpoint). */
  async listComments(owner: string, repo: string, issueNumber: number): Promise<GitHubComment[]> {
    const comments: GitHubComment[] = [];
    let page = 1;

    while (true) {
      const response = await this.request<GitHubComment[]>(
        `/repos/${owner}/${repo}/issues/${issueNumber}/comments?per_page=100&page=${page}`,
      );
      comments.push(...response);
      if (response.length < 100) break;
      page++;
    }

    return comments;
  }

  /** Update an existing comment. */
  async updateComment(params: UpdateCommentParams): Promise<void> {
    await this.request(
      `/repos/${params.owner}/${params.repo}/issues/comments/${params.comment_id}`,
      { method: "PATCH", body: { body: params.body } },
    );
  }

  /** List files changed in a PR. */
  async listPRFiles(owner: string, repo: string, prNumber: number): Promise<PullRequestFile[]> {
    const files: PullRequestFile[] = [];
    let page = 1;

    while (true) {
      const response = await this.request<PullRequestFile[]>(
        `/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`,
      );
      files.push(...response);
      if (response.length < 100) break;
      page++;
    }

    return files;
  }

  /** Close a pull request. */
  async closePR(params: { owner: string; repo: string; pull_number: number }): Promise<void> {
    await this.request(`/repos/${params.owner}/${params.repo}/pulls/${params.pull_number}`, {
      method: "PATCH",
      body: { state: "closed" },
    });
  }

  /** Add labels to a PR. */
  async addLabels(params: AddLabelsParams): Promise<void> {
    await this.request(
      `/repos/${params.owner}/${params.repo}/issues/${params.issue_number}/labels`,
      { method: "POST", body: { labels: params.labels } },
    );
  }

  private async request<T>(path: string, options?: { method?: string; body?: unknown }): Promise<T> {
    const url = `${GITHUB_API}${path}`;
    const method = options?.method ?? "GET";

    const headers: Record<string, string> = {
      Authorization: `token ${this.token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": USER_AGENT,
      "X-GitHub-Api-Version": API_VERSION,
    };

    const init: RequestInit = { method, headers };
    if (options?.body) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }

    const response = await fetch(url, init);

    if (!response.ok) {
      const body = await response.text();
      throw new GitHubApiError(response.status, method, path, body);
    }

    return (await response.json()) as T;
  }
}

export class GitHubApiError extends Error {
  constructor(
    public status: number,
    method: string,
    path: string,
    public body: string,
  ) {
    super(`GitHub API error: ${method} ${path} returned ${status}: ${body}`);
    this.name = "GitHubApiError";
  }
}
