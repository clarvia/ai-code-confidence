// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHubApiError, GitHubClient } from "../src/github.js";

describe("GitHubClient", () => {
  const token = "ghs_test_token";
  let client: GitHubClient;

  beforeEach(() => {
    client = new GitHubClient(token);
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockFetch(status: number, body: unknown): void {
    const mockFn = vi.mocked(fetch);
    mockFn.mockResolvedValueOnce(
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }

  describe("listPRCommits", () => {
    it("fetches commits for a PR", async () => {
      const commits = [
        {
          sha: "abc123",
          commit: {
            message: "feat: add feature\n\nCo-Authored-By: Claude",
            author: { name: "Test", email: "test@test.com", date: "2026-01-01T00:00:00Z" },
            committer: { name: "Test", email: "test@test.com", date: "2026-01-01T00:00:00Z" },
          },
          author: { login: "testuser" },
        },
      ];
      mockFetch(200, commits);

      const result = await client.listPRCommits("owner", "repo", 1);

      expect(result).toEqual(commits);
      expect(fetch).toHaveBeenCalledWith(
        "https://api.github.com/repos/owner/repo/pulls/1/commits?per_page=100&page=1",
        expect.objectContaining({
          method: "GET",
          headers: expect.objectContaining({
            Authorization: `token ${token}`,
          }),
        }),
      );
    });

    it("paginates when there are more than 100 commits", async () => {
      const page1 = Array.from({ length: 100 }, (_, i) => ({
        sha: `sha-${i}`,
        commit: {
          message: `commit ${i}`,
          author: { name: "Test", email: "t@t.com", date: "2026-01-01T00:00:00Z" },
          committer: { name: "Test", email: "t@t.com", date: "2026-01-01T00:00:00Z" },
        },
        author: { login: "testuser" },
      }));
      const page2 = [
        {
          sha: "sha-100",
          commit: {
            message: "commit 100",
            author: { name: "Test", email: "t@t.com", date: "2026-01-01T00:00:00Z" },
            committer: { name: "Test", email: "t@t.com", date: "2026-01-01T00:00:00Z" },
          },
          author: { login: "testuser" },
        },
      ];

      mockFetch(200, page1);
      mockFetch(200, page2);

      const result = await client.listPRCommits("owner", "repo", 1);
      expect(result).toHaveLength(101);
      expect(fetch).toHaveBeenCalledTimes(2);
    });
  });

  describe("getFileContent", () => {
    it("fetches file content", async () => {
      const content = {
        content: btoa("version: 1"),
        encoding: "base64",
        sha: "filesha",
        path: ".aicontrib.yml",
      };
      mockFetch(200, content);

      const result = await client.getFileContent("owner", "repo", ".aicontrib.yml");
      expect(result).toEqual(content);
    });

    it("returns null for 404", async () => {
      const mockFn = vi.mocked(fetch);
      mockFn.mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
      );

      const result = await client.getFileContent("owner", "repo", ".aicontrib.yml");
      expect(result).toBeNull();
    });

    it("includes ref parameter when provided", async () => {
      mockFetch(200, { content: "", encoding: "base64", sha: "s", path: "f" });

      await client.getFileContent("owner", "repo", ".aicontrib.yml", "main");
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("?ref=main"),
        expect.anything(),
      );
    });
  });

  describe("createCheckRun", () => {
    it("posts a check run", async () => {
      mockFetch(201, { id: 1 });

      await client.createCheckRun({
        owner: "owner",
        repo: "repo",
        name: "ai-code-confidence",
        head_sha: "abc123",
        status: "completed",
        conclusion: "neutral",
        output: { title: "Test", summary: "Test summary" },
      });

      expect(fetch).toHaveBeenCalledWith(
        "https://api.github.com/repos/owner/repo/check-runs",
        expect.objectContaining({ method: "POST" }),
      );
    });
  });

  describe("createComment", () => {
    it("posts a comment on a PR", async () => {
      mockFetch(201, { id: 1 });

      await client.createComment({
        owner: "owner",
        repo: "repo",
        issue_number: 5,
        body: "Hello from AI Code Confidence",
      });

      expect(fetch).toHaveBeenCalledWith(
        "https://api.github.com/repos/owner/repo/issues/5/comments",
        expect.objectContaining({ method: "POST" }),
      );
    });
  });

  describe("addLabels", () => {
    it("adds labels to a PR", async () => {
      mockFetch(200, [{ name: "ai-assisted" }]);

      await client.addLabels({
        owner: "owner",
        repo: "repo",
        issue_number: 5,
        labels: ["ai-assisted"],
      });

      expect(fetch).toHaveBeenCalledWith(
        "https://api.github.com/repos/owner/repo/issues/5/labels",
        expect.objectContaining({ method: "POST" }),
      );
    });
  });

  describe("listComments", () => {
    it("fetches comments on a PR", async () => {
      const comments = [
        { id: 1, body: "hello", user: { login: "bot", type: "Bot" } },
      ];
      mockFetch(200, comments);

      const result = await client.listComments("owner", "repo", 5);
      expect(result).toEqual(comments);
      expect(fetch).toHaveBeenCalledWith(
        "https://api.github.com/repos/owner/repo/issues/5/comments?per_page=100&page=1",
        expect.objectContaining({ method: "GET" }),
      );
    });
  });

  describe("updateComment", () => {
    it("updates an existing comment", async () => {
      mockFetch(200, { id: 1 });

      await client.updateComment({
        owner: "owner",
        repo: "repo",
        comment_id: 99,
        body: "Updated body",
      });

      expect(fetch).toHaveBeenCalledWith(
        "https://api.github.com/repos/owner/repo/issues/comments/99",
        expect.objectContaining({ method: "PATCH" }),
      );
    });
  });

  describe("listPRFiles", () => {
    it("fetches changed files for a PR", async () => {
      const files = [
        { sha: "f1", filename: "src/app.ts", status: "modified", additions: 5, deletions: 2, changes: 7 },
      ];
      mockFetch(200, files);

      const result = await client.listPRFiles("owner", "repo", 3);
      expect(result).toEqual(files);
    });
  });

  describe("closePR", () => {
    it("closes a pull request", async () => {
      mockFetch(200, { state: "closed" });

      await client.closePR({ owner: "owner", repo: "repo", pull_number: 10 });

      expect(fetch).toHaveBeenCalledWith(
        "https://api.github.com/repos/owner/repo/pulls/10",
        expect.objectContaining({ method: "PATCH" }),
      );
    });
  });

  describe("error handling", () => {
    it("throws GitHubApiError on non-OK response", async () => {
      const mockFn = vi.mocked(fetch);
      mockFn.mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 }),
      );

      await expect(client.listPRCommits("owner", "repo", 1)).rejects.toThrow(GitHubApiError);
    });

    it("includes status and path in error", async () => {
      const mockFn = vi.mocked(fetch);
      mockFn.mockResolvedValueOnce(
        new Response("rate limited", { status: 403 }),
      );

      try {
        await client.listPRCommits("owner", "repo", 1);
        expect.fail("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(GitHubApiError);
        expect((err as GitHubApiError).status).toBe(403);
      }
    });
  });
});
