// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { executeActions } from "../src/actions.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import type { GitHubClient } from "../src/github.js";
import type { PolicyDecision, ProvenanceResult } from "../src/types.js";

const ctx = { owner: "test-org", repo: "test-repo", prNumber: 42, headSha: "abc123", webhookAction: "opened" };

function mockClient(existingBotComment = false): GitHubClient {
  return {
    addLabels: vi.fn().mockResolvedValue(undefined),
    createComment: vi.fn().mockResolvedValue(undefined),
    updateComment: vi.fn().mockResolvedValue(undefined),
    createCheckRun: vi.fn().mockResolvedValue(undefined),
    closePR: vi.fn().mockResolvedValue(undefined),
    listPRCommits: vi.fn().mockResolvedValue([]),
    listPRFiles: vi.fn().mockResolvedValue([]),
    listComments: vi.fn().mockResolvedValue(
      existingBotComment
        ? [{ id: 999, body: "<!-- ai-code-confidence-bot -->\nOld comment", user: { login: "bot", type: "Bot" } }]
        : [],
    ),
    getFileContent: vi.fn().mockResolvedValue(null),
  } as unknown as GitHubClient;
}

function highConfidenceProvenance(): ProvenanceResult {
  return {
    confidence: "high",
    tool: "claude-code",
    model: "Sonnet 4.5",
    signals: [
      {
        type: "commit_trailer",
        confidence: "high",
        tool: "claude-code",
        model: "Sonnet 4.5",
        value: "Co-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>",
        commits: ["abc"],
      },
    ],
  };
}

function noSignalsProvenance(): ProvenanceResult {
  return {
    confidence: "none",
    tool: "unknown",
    model: null,
    signals: [],
  };
}

describe("executeActions", () => {
  it("executes label action", async () => {
    const client = mockClient();
    const decision: PolicyDecision = {
      actions: [{ type: "label", label: "ai-assisted" }, { type: "comment" }],
      confidence: "high",
      provenance: highConfidenceProvenance(),
      sensitiveFilesMatched: [],
      relaxedFilesMatched: [],
      warningMode: false,
      warningDaysRemaining: null,
    };

    await executeActions(client, decision, DEFAULT_CONFIG, ctx);

    expect(client.addLabels).toHaveBeenCalledWith({
      owner: "test-org",
      repo: "test-repo",
      issue_number: 42,
      labels: ["ai-assisted"],
    });
  });

  it("posts a single combined comment with provenance summary", async () => {
    const client = mockClient();
    const decision: PolicyDecision = {
      actions: [{ type: "comment" }],
      confidence: "high",
      provenance: highConfidenceProvenance(),
      sensitiveFilesMatched: [],
      relaxedFilesMatched: [],
      warningMode: false,
      warningDaysRemaining: null,
    };

    await executeActions(client, decision, DEFAULT_CONFIG, ctx);

    expect(client.createComment).toHaveBeenCalledOnce();
    const body = vi.mocked(client.createComment).mock.calls[0][0].body;
    expect(body).toContain("<!-- ai-code-confidence-bot -->");
    expect(body).toContain("AI Contribution Policy");
    expect(body).toContain("HIGH CONFIDENCE");
    expect(body).toContain("Claude Code");
  });

  it("posts 'none detected' comment for no signals", async () => {
    const client = mockClient();
    const decision: PolicyDecision = {
      actions: [{ type: "comment" }],
      confidence: "none",
      provenance: noSignalsProvenance(),
      sensitiveFilesMatched: [],
      relaxedFilesMatched: [],
      warningMode: false,
      warningDaysRemaining: null,
    };

    await executeActions(client, decision, DEFAULT_CONFIG, ctx);

    const body = vi.mocked(client.createComment).mock.calls[0][0].body;
    expect(body).toContain("NONE DETECTED");
    expect(body).toContain("does not mean no AI was used");
  });

  it("includes disclosure section when request-disclosure action present", async () => {
    const client = mockClient();
    const decision: PolicyDecision = {
      actions: [{ type: "comment" }, { type: "request-disclosure" }],
      confidence: "medium",
      provenance: highConfidenceProvenance(),
      sensitiveFilesMatched: [],
      relaxedFilesMatched: [],
      warningMode: false,
      warningDaysRemaining: null,
    };

    await executeActions(client, decision, DEFAULT_CONFIG, ctx);

    const body = vi.mocked(client.createComment).mock.calls[0][0].body;
    expect(body).toContain("Disclosure Requested");
    expect(body).toContain("Which AI tool(s) you used");
    // Should be a single combined comment, not two separate ones
    expect(client.createComment).toHaveBeenCalledOnce();
  });

  it("includes attestation checklist from config", async () => {
    const client = mockClient();
    const decision: PolicyDecision = {
      actions: [{ type: "comment" }, { type: "require-attestation" }],
      confidence: "high",
      provenance: highConfidenceProvenance(),
      sensitiveFilesMatched: [],
      relaxedFilesMatched: [],
      warningMode: false,
      warningDaysRemaining: null,
    };

    await executeActions(client, decision, DEFAULT_CONFIG, ctx);

    const body = vi.mocked(client.createComment).mock.calls[0][0].body;
    expect(body).toContain("Attestation Required");
    expect(body).toContain("- [ ] I have reviewed all AI-generated code in this PR");
    expect(body).toContain("- [ ] I have tested the changes locally");
    expect(body).toContain("Describe your review process");
  });

  it("includes request-changes section with sensitive file list", async () => {
    const client = mockClient();
    const decision: PolicyDecision = {
      actions: [{ type: "comment" }, { type: "request-changes" }],
      confidence: "high",
      provenance: highConfidenceProvenance(),
      sensitiveFilesMatched: ["src/auth/login.ts"],
      relaxedFilesMatched: [],
      warningMode: false,
      warningDaysRemaining: null,
    };

    await executeActions(client, decision, DEFAULT_CONFIG, ctx);

    const body = vi.mocked(client.createComment).mock.calls[0][0].body;
    expect(body).toContain("Sensitive Files");
    expect(body).toContain("`src/auth/login.ts`");
  });

  it("auto-close posts comment and closes PR", async () => {
    const client = mockClient();
    const decision: PolicyDecision = {
      actions: [{ type: "auto-close" }],
      confidence: "high",
      provenance: highConfidenceProvenance(),
      sensitiveFilesMatched: [],
      relaxedFilesMatched: [],
      warningMode: false,
      warningDaysRemaining: null,
    };

    await executeActions(client, decision, DEFAULT_CONFIG, ctx);

    const body = vi.mocked(client.createComment).mock.calls[0][0].body;
    expect(body).toContain("PR Auto-Closed");
    expect(client.closePR).toHaveBeenCalledWith({
      owner: "test-org",
      repo: "test-repo",
      pull_number: 42,
    });
  });

  describe("auto-close guard", () => {
    it("does not close PR on synchronize events", async () => {
      const client = mockClient();
      const syncCtx = { ...ctx, webhookAction: "synchronize" };
      const decision: PolicyDecision = {
        actions: [{ type: "auto-close" }],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: false,
        warningDaysRemaining: null,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, syncCtx);

      // Comment should still be posted (to update provenance info)
      expect(client.createComment).toHaveBeenCalledOnce();
      // But PR should NOT be closed on re-push
      expect(client.closePR).not.toHaveBeenCalled();
    });

    it("closes PR on opened events", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [{ type: "auto-close" }],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: false,
        warningDaysRemaining: null,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx); // ctx has webhookAction: "opened"

      expect(client.closePR).toHaveBeenCalledOnce();
    });
  });

  describe("idempotency", () => {
    it("updates existing bot comment instead of creating duplicate", async () => {
      const client = mockClient(true); // existing bot comment
      const decision: PolicyDecision = {
        actions: [{ type: "comment" }],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: false,
        warningDaysRemaining: null,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      expect(client.createComment).not.toHaveBeenCalled();
      expect(client.updateComment).toHaveBeenCalledOnce();
      expect(vi.mocked(client.updateComment).mock.calls[0][0].comment_id).toBe(999);
    });

    it("creates new comment when no existing bot comment found", async () => {
      const client = mockClient(false); // no existing comment
      const decision: PolicyDecision = {
        actions: [{ type: "comment" }],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: false,
        warningDaysRemaining: null,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      expect(client.createComment).toHaveBeenCalledOnce();
      expect(client.updateComment).not.toHaveBeenCalled();
    });
  });

  describe("check run", () => {
    it("always creates a check run", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [{ type: "label", label: "ai-assisted" }, { type: "comment" }],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: false,
        warningDaysRemaining: null,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      expect(client.createCheckRun).toHaveBeenCalledOnce();
      const params = vi.mocked(client.createCheckRun).mock.calls[0][0];
      expect(params.name).toBe("ai-code-confidence");
      expect(params.head_sha).toBe("abc123");
      expect(params.status).toBe("completed");
    });

    it("conclusion is action_required when attestation needed", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [{ type: "require-attestation" }],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: false,
        warningDaysRemaining: null,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      const params = vi.mocked(client.createCheckRun).mock.calls[0][0];
      expect(params.conclusion).toBe("action_required");
    });

    it("conclusion is failure when auto-closed", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [{ type: "auto-close" }],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: false,
        warningDaysRemaining: null,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      const params = vi.mocked(client.createCheckRun).mock.calls[0][0];
      expect(params.conclusion).toBe("failure");
    });

    it("conclusion is success when no signals", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [{ type: "comment" }],
        confidence: "none",
        provenance: noSignalsProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: false,
        warningDaysRemaining: null,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      const params = vi.mocked(client.createCheckRun).mock.calls[0][0];
      expect(params.conclusion).toBe("success");
    });

    it("conclusion is neutral for info-only high confidence", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [{ type: "label", label: "ai-assisted" }, { type: "comment" }],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: false,
        warningDaysRemaining: null,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      const params = vi.mocked(client.createCheckRun).mock.calls[0][0];
      expect(params.conclusion).toBe("neutral");
    });
  });

  describe("warning mode", () => {
    it("posts warning mode comment instead of enforcement comment", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [
          { type: "label", label: "ai-assisted" },
          { type: "comment" },
          { type: "require-attestation" },
        ],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: true,
        warningDaysRemaining: 23,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      const body = vi.mocked(client.createComment).mock.calls[0][0].body;
      expect(body).toContain("Warning Mode");
      expect(body).toContain("23 days remaining");
      expect(body).toContain("This PR would trigger:");
      expect(body).toContain("No action required now");
    });

    it("does not close PR during warning mode even with auto-close action", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [{ type: "auto-close" }],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: true,
        warningDaysRemaining: 15,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      expect(client.closePR).not.toHaveBeenCalled();
    });

    it("check run conclusion is neutral (not action_required) during warning mode", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [{ type: "require-attestation" }],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: true,
        warningDaysRemaining: 10,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      const params = vi.mocked(client.createCheckRun).mock.calls[0][0];
      expect(params.conclusion).toBe("neutral");
      expect(params.output!.title).toContain("Warning mode");
    });

    it("still applies labels during warning mode", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [
          { type: "label", label: "ai-assisted" },
          { type: "comment" },
        ],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: true,
        warningDaysRemaining: 30,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      expect(client.addLabels).toHaveBeenCalledWith({
        owner: "test-org",
        repo: "test-repo",
        issue_number: 42,
        labels: ["ai-assisted"],
      });
    });

    it("does not post warning comment when only label actions", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [{ type: "label", label: "ai-assisted" }],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: [],
        relaxedFilesMatched: [],
        warningMode: true,
        warningDaysRemaining: 20,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      // Labels still applied
      expect(client.addLabels).toHaveBeenCalled();
      // But no comment — nothing to warn about beyond the label
      expect(client.createComment).not.toHaveBeenCalled();
      expect(client.updateComment).not.toHaveBeenCalled();
    });

    it("shows sensitive files in warning mode comment", async () => {
      const client = mockClient();
      const decision: PolicyDecision = {
        actions: [
          { type: "label", label: "ai-assisted-sensitive" },
          { type: "request-changes" },
        ],
        confidence: "high",
        provenance: highConfidenceProvenance(),
        sensitiveFilesMatched: ["src/auth/login.ts"],
        relaxedFilesMatched: [],
        warningMode: true,
        warningDaysRemaining: 5,
      };

      await executeActions(client, decision, DEFAULT_CONFIG, ctx);

      const body = vi.mocked(client.createComment).mock.calls[0][0].body;
      expect(body).toContain("Warning Mode");
      expect(body).toContain("Sensitive files detected");
      expect(body).toContain("`src/auth/login.ts`");
    });
  });

  it("does not post comment when only label actions", async () => {
    const client = mockClient();
    const decision: PolicyDecision = {
      actions: [{ type: "label", label: "ai-assisted" }],
      confidence: "high",
      provenance: highConfidenceProvenance(),
      sensitiveFilesMatched: [],
      relaxedFilesMatched: [],
      warningMode: false,
      warningDaysRemaining: null,
    };

    await executeActions(client, decision, DEFAULT_CONFIG, ctx);

    expect(client.createComment).not.toHaveBeenCalled();
    expect(client.updateComment).not.toHaveBeenCalled();
    // But check run should still be created
    expect(client.createCheckRun).toHaveBeenCalledOnce();
  });
});
