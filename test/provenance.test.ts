// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { detectProvenance, parseAgentTrace } from "../src/provenance.js";
import type { AgentTraceRecord, GitHubCommit } from "../src/types.js";

function makeCommit(sha: string, message: string, date = "2026-03-15T10:00:00Z"): GitHubCommit {
  return {
    sha,
    commit: {
      message,
      author: { name: "Test", email: "test@test.com", date },
      committer: { name: "Test", email: "test@test.com", date },
    },
    author: { login: "testuser" },
  };
}

describe("detectProvenance", () => {
  describe("L1: commit trailers", () => {
    it("detects Co-Authored-By: Claude trailer", () => {
      const commits = [
        makeCommit("abc", "feat: add auth\n\nCo-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>"),
      ];
      const result = detectProvenance(commits, "feature/auth");

      expect(result.confidence).toBe("high");
      expect(result.tool).toBe("claude-code");
      expect(result.model).toBe("Sonnet 4.5");
      expect(result.signals).toHaveLength(1);
      expect(result.signals[0].type).toBe("commit_trailer");
      expect(result.signals[0].commits).toEqual(["abc"]);
    });

    it("detects Claude trailer without model name", () => {
      const commits = [
        makeCommit("abc", "fix: bug\n\nCo-Authored-By: Claude <noreply@anthropic.com>"),
      ];
      const result = detectProvenance(commits, "fix/bug");

      expect(result.confidence).toBe("high");
      expect(result.tool).toBe("claude-code");
      expect(result.model).toBeNull();
    });

    it("detects Made-with: Cursor trailer", () => {
      const commits = [makeCommit("def", "feat: new feature\n\nMade-with: Cursor")];
      const result = detectProvenance(commits, "feature/new");

      expect(result.confidence).toBe("high");
      expect(result.tool).toBe("cursor");
    });

    it("detects aider trailer", () => {
      const commits = [
        makeCommit("ghi", "refactor: cleanup\n\nCo-Authored-By: aider (https://aider.chat)"),
      ];
      const result = detectProvenance(commits, "refactor/cleanup");

      expect(result.confidence).toBe("high");
      expect(result.tool).toBe("aider");
    });

    it("detects Windsurf trailer", () => {
      const commits = [makeCommit("jkl", "feat: ui\n\nMade-with: Windsurf")];
      const result = detectProvenance(commits, "feature/ui");

      expect(result.confidence).toBe("high");
      expect(result.tool).toBe("windsurf");
    });
  });

  describe("L1: commit body text", () => {
    it("detects 'Generated with Claude Code' in commit body", () => {
      const commits = [makeCommit("abc", "feat: add feature\n\nGenerated with Claude Code")];
      const result = detectProvenance(commits, "feature/add");

      expect(result.confidence).toBe("high");
      expect(result.tool).toBe("claude-code");
      expect(result.signals.some((s) => s.type === "commit_body")).toBe(true);
    });

    it("detects both trailer and body in same commit", () => {
      const commits = [
        makeCommit(
          "abc",
          "feat: add auth\n\nGenerated with Claude Code\n\nCo-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>",
        ),
      ];
      const result = detectProvenance(commits, "feature/auth");

      expect(result.confidence).toBe("high");
      expect(result.signals.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("L2: branch name patterns", () => {
    it("detects codex- branch prefix", () => {
      const result = detectProvenance([], "codex-fix-bug");

      expect(result.confidence).toBe("medium");
      expect(result.tool).toBe("codex");
      expect(result.signals[0].type).toBe("branch_name");
    });

    it("detects ai- branch prefix", () => {
      const result = detectProvenance([], "ai-generated-feature");

      expect(result.confidence).toBe("medium");
    });

    it("detects cursor- branch prefix", () => {
      const result = detectProvenance([], "cursor-feature-123");

      expect(result.confidence).toBe("medium");
      expect(result.tool).toBe("cursor");
    });

    it("does not flag normal branch names", () => {
      const result = detectProvenance([], "feature/add-login");
      expect(result.confidence).toBe("none");
      expect(result.signals).toHaveLength(0);
    });
  });

  describe("L2: burst commits", () => {
    it("detects 3+ commits within 10 seconds", () => {
      const commits = [
        makeCommit("a", "commit 1", "2026-03-15T10:00:00Z"),
        makeCommit("b", "commit 2", "2026-03-15T10:00:03Z"),
        makeCommit("c", "commit 3", "2026-03-15T10:00:06Z"),
      ];
      const result = detectProvenance(commits, "feature/fast");

      expect(result.signals.some((s) => s.type === "burst_commits")).toBe(true);
      expect(result.confidence).toBe("medium");
    });

    it("does not flag normal commit timing", () => {
      const commits = [
        makeCommit("a", "commit 1", "2026-03-15T10:00:00Z"),
        makeCommit("b", "commit 2", "2026-03-15T10:05:00Z"),
        makeCommit("c", "commit 3", "2026-03-15T10:10:00Z"),
      ];
      const result = detectProvenance(commits, "feature/slow");

      expect(result.signals.some((s) => s.type === "burst_commits")).toBe(false);
    });

    it("does not flag fewer than 3 commits", () => {
      const commits = [
        makeCommit("a", "commit 1", "2026-03-15T10:00:00Z"),
        makeCommit("b", "commit 2", "2026-03-15T10:00:01Z"),
      ];
      const result = detectProvenance(commits, "feature/few");

      expect(result.signals.some((s) => s.type === "burst_commits")).toBe(false);
    });
  });

  describe("overall resolution", () => {
    it("returns 'none' when no signals found", () => {
      const commits = [makeCommit("abc", "fix: typo in readme")];
      const result = detectProvenance(commits, "fix/typo");

      expect(result.confidence).toBe("none");
      expect(result.tool).toBe("unknown");
      expect(result.model).toBeNull();
      expect(result.signals).toHaveLength(0);
    });

    it("high confidence wins over medium", () => {
      const commits = [
        makeCommit("abc", "feat: thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>"),
      ];
      // Branch also matches as medium confidence
      const result = detectProvenance(commits, "claude-feature");

      expect(result.confidence).toBe("high");
    });

    it("aggregates signals from multiple commits", () => {
      const commits = [
        makeCommit("abc", "feat: a\n\nCo-Authored-By: Claude <noreply@anthropic.com>"),
        makeCommit("def", "feat: b\n\nCo-Authored-By: Claude <noreply@anthropic.com>"),
        makeCommit("ghi", "feat: c"),
      ];
      const result = detectProvenance(commits, "feature/multi");

      expect(result.confidence).toBe("high");
      expect(result.signals.filter((s) => s.type === "commit_trailer")).toHaveLength(2);
    });
  });

  describe("L1: Agent Trace records", () => {
    it("detects AI contribution from Agent Trace with cursor tool", () => {
      const record: AgentTraceRecord = {
        version: "0.1",
        files: [
          {
            path: "src/api.ts",
            conversations: [
              {
                contributor: { type: "ai", model_id: "anthropic/claude-opus-4-5" },
                ranges: [{ start_line: 10, end_line: 50 }],
              },
            ],
          },
        ],
        tool: { name: "cursor", version: "2.4.0" },
      };

      const result = detectProvenance([], "feature/test", [record]);

      expect(result.confidence).toBe("high");
      expect(result.tool).toBe("cursor");
      expect(result.model).toBe("anthropic/claude-opus-4-5");
      const agentSignals = result.signals.filter((s) => s.type === "agent_trace");
      expect(agentSignals).toHaveLength(1);
      expect(agentSignals[0].value).toContain("cursor");
      expect(agentSignals[0].value).toContain("1 file");
    });

    it("detects multiple AI files from Agent Trace", () => {
      const record: AgentTraceRecord = {
        version: "0.1",
        files: [
          {
            path: "src/api.ts",
            conversations: [{ contributor: { type: "ai", model_id: "anthropic/claude-sonnet-4-5" } }],
          },
          {
            path: "src/handler.ts",
            conversations: [{ contributor: { type: "mixed" } }],
          },
          {
            path: "src/utils.ts",
            conversations: [{ contributor: { type: "human" } }],
          },
        ],
        tool: { name: "cursor" },
      };

      const result = detectProvenance([], "main", [record]);

      expect(result.confidence).toBe("high");
      const agentSignals = result.signals.filter((s) => s.type === "agent_trace");
      expect(agentSignals[0].value).toContain("2 files"); // api.ts (ai) + handler.ts (mixed), not utils.ts (human)
    });

    it("maps claude-code tool name correctly", () => {
      const record: AgentTraceRecord = {
        version: "0.1",
        files: [
          {
            path: "src/app.ts",
            conversations: [{ contributor: { type: "ai" } }],
          },
        ],
        tool: { name: "Claude Code" },
      };

      const result = detectProvenance([], "main", [record]);

      expect(result.tool).toBe("claude-code");
    });

    it("ignores Agent Trace with only human contributors and unknown tool", () => {
      const record: AgentTraceRecord = {
        version: "0.1",
        files: [
          {
            path: "src/app.ts",
            conversations: [{ contributor: { type: "human" } }],
          },
        ],
      };

      const result = detectProvenance([], "main", [record]);

      expect(result.signals.filter((s) => s.type === "agent_trace")).toHaveLength(0);
    });

    it("produces signal for known tool even with no AI files", () => {
      const record: AgentTraceRecord = {
        version: "0.1",
        files: [],
        tool: { name: "cursor" },
      };

      const result = detectProvenance([], "main", [record]);

      // Known tool is enough to produce a signal
      expect(result.signals.filter((s) => s.type === "agent_trace")).toHaveLength(1);
      expect(result.tool).toBe("cursor");
    });

    it("combines Agent Trace signals with commit trailer signals", () => {
      const commits = [
        makeCommit("abc", "feat: add api\n\nCo-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>"),
      ];
      const record: AgentTraceRecord = {
        version: "0.1",
        files: [
          {
            path: "src/api.ts",
            conversations: [{ contributor: { type: "ai", model_id: "anthropic/claude-sonnet-4-5" } }],
          },
        ],
        tool: { name: "cursor" },
      };

      const result = detectProvenance(commits, "main", [record]);

      expect(result.confidence).toBe("high");
      expect(result.signals.length).toBeGreaterThanOrEqual(2);
      expect(result.signals.some((s) => s.type === "commit_trailer")).toBe(true);
      expect(result.signals.some((s) => s.type === "agent_trace")).toBe(true);
    });
  });

  describe("parseAgentTrace", () => {
    it("parses valid Agent Trace JSON", () => {
      const json = JSON.stringify({
        version: "0.1",
        id: "trace-abc",
        files: [{ path: "src/api.ts" }],
        tool: { name: "cursor", version: "2.4.0" },
      });

      const result = parseAgentTrace(json);

      expect(result).not.toBeNull();
      expect(result!.version).toBe("0.1");
      expect(result!.files).toHaveLength(1);
      expect(result!.tool!.name).toBe("cursor");
    });

    it("returns null for invalid JSON", () => {
      expect(parseAgentTrace("not json")).toBeNull();
    });

    it("returns null for JSON without version", () => {
      expect(parseAgentTrace(JSON.stringify({ files: [] }))).toBeNull();
    });

    it("returns null for JSON without files array", () => {
      expect(parseAgentTrace(JSON.stringify({ version: "0.1" }))).toBeNull();
    });

    it("returns null for non-object JSON", () => {
      expect(parseAgentTrace('"just a string"')).toBeNull();
      expect(parseAgentTrace("42")).toBeNull();
      expect(parseAgentTrace("null")).toBeNull();
    });
  });
});
