// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Integration tests: send a crafted webhook through the full worker pipeline.
 *
 * These tests exercise the real code path end-to-end:
 *   webhook → signature verification → handler → auth → GitHub API reads
 *   → provenance detection → policy evaluation → GitHub API writes
 *
 * The only thing mocked is `globalThis.fetch` (to intercept outbound GitHub API
 * calls) and `crypto.subtle` for JWT signing (to avoid needing a real RSA key).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Type the global fetch for overriding in tests
declare const globalThis: { fetch: typeof fetch };

/** Shape of the JSON response from the worker's handler. */
interface WorkerResponse {
  message: string;
  pr?: number;
  confidence?: string;
  signals?: number;
  actions?: string[];
  error?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const WEBHOOK_SECRET = "test-secret-for-integration";
const APP_ID = "99999";
const FAKE_TOKEN = "ghs_fake_installation_token_abc";

const env = {
  APP_ID,
  PRIVATE_KEY: "not-used-because-auth-is-mocked",
  WEBHOOK_SECRET,
};

/** Compute a real HMAC-SHA256 signature for webhook verification. */
async function signPayload(payload: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `sha256=${hex}`;
}

/** Build a minimal but complete PR webhook payload. */
function makePRPayload(overrides: {
  action?: string;
  prNumber?: number;
  headRef?: string;
  baseRef?: string;
  headSha?: string;
} = {}) {
  return {
    action: overrides.action ?? "opened",
    number: overrides.prNumber ?? 42,
    installation: { id: 1 },
    repository: {
      owner: { login: "test-org" },
      name: "test-repo",
      full_name: "test-org/test-repo",
    },
    pull_request: {
      number: overrides.prNumber ?? 42,
      title: "Test PR",
      body: "Some PR description",
      head: { sha: overrides.headSha ?? "abc123", ref: overrides.headRef ?? "feature/test" },
      base: { sha: "def456", ref: overrides.baseRef ?? "main" },
      user: { login: "contributor" },
    },
  };
}

/** Build a GitHub commit object. */
function makeGitHubCommit(sha: string, message: string, date = "2026-03-15T10:00:00Z") {
  return {
    sha,
    commit: {
      message,
      author: { name: "Test User", email: "test@example.com", date },
      committer: { name: "Test User", email: "test@example.com", date },
    },
    author: { login: "contributor" },
  };
}

/** Build a GitHub file object. */
function makeGitHubFile(filename: string, additions = 10, deletions = 2) {
  return {
    sha: "file-sha",
    filename,
    status: "modified",
    additions,
    deletions,
    changes: additions + deletions,
  };
}

/** Encode a string to base64 (as GitHub API returns file content). */
function toBase64(str: string): string {
  return btoa(str);
}

// ---------------------------------------------------------------------------
// GitHub API mock router
// ---------------------------------------------------------------------------

interface GitHubMockConfig {
  commits: ReturnType<typeof makeGitHubCommit>[];
  files: ReturnType<typeof makeGitHubFile>[];
  /** Raw YAML content for .aicontrib.yml, or null for 404. */
  configYaml: string | null;
  /** Map of file path → raw file content for getFileContent calls beyond config. */
  extraFiles?: Record<string, string>;
}

/**
 * Creates a fetch mock that handles:
 * - POST /app/installations/.../access_tokens → returns a fake token
 * - GET  /repos/.../pulls/.../commits → returns commits
 * - GET  /repos/.../pulls/.../files → returns files
 * - GET  /repos/.../contents/.aicontrib.yml → returns config or 404
 * - GET  /repos/.../contents/<path> → returns extraFiles content or 404
 * - POST /repos/.../check-runs → records the call
 * - POST /repos/.../issues/.../comments → records the call
 * - POST /repos/.../issues/.../labels → records the call
 * - PATCH /repos/.../pulls/... → records the call (close PR)
 * - GET  /repos/.../issues/.../comments → returns empty array (no existing bot comment)
 */
function createGitHubMock(config: GitHubMockConfig) {
  const calls: { method: string; url: string; body: unknown }[] = [];

  const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? (typeof input === "object" && "method" in input ? (input as Request).method : "GET");
    const body = init?.body ? JSON.parse(init.body as string) : null;

    calls.push({ method, url, body });

    // Auth: installation token
    if (url.includes("/app/installations/") && url.includes("/access_tokens")) {
      return new Response(JSON.stringify({ token: FAKE_TOKEN }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }

    // List PR commits
    if (url.includes("/pulls/") && url.includes("/commits")) {
      return new Response(JSON.stringify(config.commits), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // List PR files
    if (url.includes("/pulls/") && url.includes("/files")) {
      return new Response(JSON.stringify(config.files), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Get file content — .aicontrib.yml
    if (url.includes("/contents/.aicontrib.yml")) {
      if (config.configYaml === null) {
        return new Response(JSON.stringify({ message: "Not Found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          content: toBase64(config.configYaml),
          encoding: "base64",
          sha: "config-sha",
          path: ".aicontrib.yml",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    // Get file content — other files (Agent Trace, etc.)
    if (url.includes("/contents/") && method === "GET") {
      const pathMatch = url.match(/\/contents\/(.+?)(?:\?|$)/);
      const filePath = pathMatch ? decodeURIComponent(pathMatch[1]) : "";
      if (config.extraFiles && filePath in config.extraFiles) {
        return new Response(
          JSON.stringify({
            content: toBase64(config.extraFiles[filePath]),
            encoding: "base64",
            sha: "extra-file-sha",
            path: filePath,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ message: "Not Found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    // List issue comments (for idempotent comment check)
    if (url.includes("/issues/") && url.includes("/comments") && method === "GET") {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Write operations — just return success
    if (method === "POST" || method === "PATCH") {
      return new Response(JSON.stringify({ id: 1 }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Fallback
    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  });

  return { mockFetch, calls };
}

/** Find calls to a specific GitHub API endpoint. */
function findCalls(calls: { method: string; url: string; body: unknown }[], pattern: string, method?: string) {
  return calls.filter(
    (c) => c.url.includes(pattern) && (!method || c.method === method),
  );
}

// ---------------------------------------------------------------------------
// We need to mock auth (JWT signing requires a real RSA key) but keep
// everything else real. Mock only getInstallationToken.
// ---------------------------------------------------------------------------

vi.mock("../src/auth.js", () => ({
  getInstallationToken: vi.fn().mockResolvedValue("ghs_fake_installation_token_abc"),
  createAppJwt: vi.fn().mockResolvedValue("fake.jwt.token"),
}));

// Import the worker AFTER mocks are set up
import worker from "../src/index.js";

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Integration: full webhook pipeline", () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  // Helper to send a webhook through the worker
  async function sendWebhook(payload: object, mockConfig: GitHubMockConfig) {
    const { mockFetch, calls } = createGitHubMock(mockConfig);
    globalThis.fetch = mockFetch;

    const body = JSON.stringify(payload);
    const signature = await signPayload(body, WEBHOOK_SECRET);

    const request = new Request("https://bot.example.com/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-github-event": "pull_request",
        "x-hub-signature-256": signature,
        "x-github-delivery": "test-delivery-123",
      },
      body,
    });

    const response = await worker.fetch(request, env);
    const responseBody = (await response.json()) as WorkerResponse;

    return { response, responseBody, calls, mockFetch };
  }

  // -------------------------------------------------------------------------
  // Test 1: PR with Claude Code commit trailers
  // -------------------------------------------------------------------------

  it("detects Claude Code signals, posts comment, adds label, creates check", async () => {
    const payload = makePRPayload();
    const { responseBody, calls } = await sendWebhook(payload, {
      commits: [
        makeGitHubCommit("commit1", "feat: add auth\n\nGenerated with Claude Code\n\nCo-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>"),
        makeGitHubCommit("commit2", "fix: typo"),
      ],
      files: [makeGitHubFile("src/auth.ts"), makeGitHubFile("src/utils.ts")],
      configYaml: "version: 1\nwarning_mode:\n  warning_period_days: 0\n",
    });

    // Worker returns success with provenance info
    expect(responseBody.message).toBe("PR processed");
    expect(responseBody.confidence).toBe("high");
    expect(responseBody.signals).toBeGreaterThanOrEqual(1);

    // Label was applied
    const labelCalls = findCalls(calls, "/labels", "POST");
    expect(labelCalls.length).toBe(1);
    expect(labelCalls[0].body).toEqual({ labels: ["ai-assisted"] });

    // Comment was posted
    const commentCalls = findCalls(calls, "/comments", "POST");
    expect(commentCalls.length).toBe(1);
    const commentBody = (commentCalls[0].body as { body: string }).body;
    expect(commentBody).toContain("ai-code-confidence-bot");
    expect(commentBody).toContain("AI Contribution Policy");
    expect(commentBody).toContain("HIGH CONFIDENCE");
    expect(commentBody).toContain("Claude Code");
    expect(commentBody).toContain("Co-Authored-By");

    // Check run was created
    const checkCalls = findCalls(calls, "/check-runs", "POST");
    expect(checkCalls.length).toBe(1);
    const checkBody = checkCalls[0].body as { conclusion: string; output: { title: string } };
    expect(checkBody.conclusion).toBe("neutral"); // info-only default actions
    expect(checkBody.output.title).toContain("high confidence");
  });

  // -------------------------------------------------------------------------
  // Test 2: PR with no AI signals
  // -------------------------------------------------------------------------

  it("posts 'none detected' comment and success check for clean PR", async () => {
    const payload = makePRPayload({ headRef: "feature/normal-work" });
    const { responseBody, calls } = await sendWebhook(payload, {
      commits: [
        makeGitHubCommit("c1", "feat: add feature"),
        makeGitHubCommit("c2", "test: add tests"),
      ],
      files: [makeGitHubFile("src/feature.ts"), makeGitHubFile("test/feature.test.ts")],
      configYaml: "version: 1\nwarning_mode:\n  warning_period_days: 0\n",
    });

    expect(responseBody.confidence).toBe("none");
    expect(responseBody.signals).toBe(0);

    // Comment says none detected
    const commentCalls = findCalls(calls, "/comments", "POST");
    expect(commentCalls.length).toBe(1);
    const commentBody = (commentCalls[0].body as { body: string }).body;
    expect(commentBody).toContain("NONE DETECTED");
    expect(commentBody).toContain("does not mean no AI was used");

    // Check run is success
    const checkCalls = findCalls(calls, "/check-runs", "POST");
    expect(checkCalls.length).toBe(1);
    expect((checkCalls[0].body as { conclusion: string }).conclusion).toBe("success");

    // No label applied (default none-confidence only has comment action)
    const labelCalls = findCalls(calls, "/labels", "POST");
    expect(labelCalls.length).toBe(0);
  });

  // -------------------------------------------------------------------------
  // Test 3: Sensitive file escalation
  // -------------------------------------------------------------------------

  it("escalates to request-changes when AI touches sensitive files", async () => {
    const payload = makePRPayload();
    const configYaml = `
version: 1
warning_mode:
  warning_period_days: 0
sensitive_paths:
  - "src/auth/**"
  - "*.sql"
on_ai_detected_sensitive:
  confidence_high:
    - label: ai-assisted-sensitive
    - request-changes
    - require-attestation
`;

    const { responseBody, calls } = await sendWebhook(payload, {
      commits: [
        makeGitHubCommit("c1", "feat: update auth\n\nCo-Authored-By: Claude <noreply@anthropic.com>"),
      ],
      files: [
        makeGitHubFile("src/auth/login.ts"),
        makeGitHubFile("src/utils.ts"),
      ],
      configYaml,
    });

    expect(responseBody.confidence).toBe("high");

    // Sensitive label applied
    const labelCalls = findCalls(calls, "/labels", "POST");
    expect(labelCalls.length).toBe(1);
    expect(labelCalls[0].body).toEqual({ labels: ["ai-assisted-sensitive"] });

    // Comment mentions sensitive files and attestation
    const commentCalls = findCalls(calls, "/comments", "POST");
    const commentBody = (commentCalls[0].body as { body: string }).body;
    expect(commentBody).toContain("Sensitive Files");
    expect(commentBody).toContain("src/auth/login.ts");
    expect(commentBody).toContain("Attestation Required");

    // Check run is action_required (blocking)
    const checkCalls = findCalls(calls, "/check-runs", "POST");
    expect((checkCalls[0].body as { conclusion: string }).conclusion).toBe("action_required");
  });

  // -------------------------------------------------------------------------
  // Test 4: Warning mode
  // -------------------------------------------------------------------------

  it("shows warning mode comment and does not block during warning period", async () => {
    const configYaml = `
version: 1
warning_mode:
  warning_period_days: 30
  installed_at: null
on_ai_detected:
  confidence_high:
    - label: ai-assisted
    - comment
    - require-attestation
    - auto-close
`;

    const payload = makePRPayload();
    const { responseBody, calls } = await sendWebhook(payload, {
      commits: [
        makeGitHubCommit("c1", "feat: stuff\n\nCo-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>"),
      ],
      files: [makeGitHubFile("src/app.ts")],
      configYaml,
    });

    expect(responseBody.confidence).toBe("high");

    // Comment is warning mode, not enforcement
    const commentCalls = findCalls(calls, "/comments", "POST");
    expect(commentCalls.length).toBe(1);
    const commentBody = (commentCalls[0].body as { body: string }).body;
    expect(commentBody).toContain("Warning Mode");
    expect(commentBody).toContain("30 days remaining");
    expect(commentBody).toContain("This PR would trigger:");
    expect(commentBody).toContain("No action required now");

    // PR was NOT closed (even though auto-close is in actions)
    const closeCalls = findCalls(calls, "/pulls/42", "PATCH");
    expect(closeCalls.length).toBe(0);

    // Check run is neutral (not action_required or failure)
    const checkCalls = findCalls(calls, "/check-runs", "POST");
    const checkBody = checkCalls[0].body as { conclusion: string; output: { title: string } };
    expect(checkBody.conclusion).toBe("neutral");
    expect(checkBody.output.title).toContain("Warning mode");
  });

  // -------------------------------------------------------------------------
  // Test 5: Agent Trace file in PR
  // -------------------------------------------------------------------------

  it("detects AI signals from Agent Trace JSON files in the PR", async () => {
    const agentTrace = JSON.stringify({
      version: "0.1",
      id: "trace-123",
      files: [
        {
          path: "src/api.ts",
          conversations: [
            {
              contributor: { type: "ai", model_id: "anthropic/claude-opus-4-5" },
              ranges: [{ start_line: 1, end_line: 100 }],
            },
          ],
        },
      ],
      tool: { name: "cursor", version: "2.4.0" },
    });

    const payload = makePRPayload({ headRef: "feature/api" });
    const { responseBody, calls } = await sendWebhook(payload, {
      commits: [
        makeGitHubCommit("c1", "feat: new API endpoint"), // no commit trailers
      ],
      files: [
        makeGitHubFile("src/api.ts"),
        makeGitHubFile(".agent-trace.json"),
      ],
      configYaml: null,
      extraFiles: {
        ".agent-trace.json": agentTrace,
      },
    });

    expect(responseBody.confidence).toBe("high");
    expect(responseBody.signals).toBeGreaterThanOrEqual(1);

    // Comment shows Agent Trace signal
    const commentCalls = findCalls(calls, "/comments", "POST");
    const commentBody = (commentCalls[0].body as { body: string }).body;
    expect(commentBody).toContain("HIGH CONFIDENCE");
    expect(commentBody).toContain("Agent Trace");
    expect(commentBody).toContain("cursor");
  });

  // -------------------------------------------------------------------------
  // Test 6: L2 safety constraint — medium confidence cannot auto-close
  // -------------------------------------------------------------------------

  it("strips auto-close from medium-confidence signals even if config allows it", async () => {
    const configYaml = `
version: 1
warning_mode:
  warning_period_days: 0
on_ai_detected:
  confidence_medium:
    - label: possibly-ai
    - comment
    - auto-close
`;

    const payload = makePRPayload({ headRef: "codex-fix-something" }); // branch triggers L2
    const { responseBody, calls } = await sendWebhook(payload, {
      commits: [makeGitHubCommit("c1", "fix: something")],
      files: [makeGitHubFile("src/app.ts")],
      configYaml,
    });

    expect(responseBody.confidence).toBe("medium");

    // auto-close should be stripped — PR stays open
    const closeCalls = findCalls(calls, "/pulls/42", "PATCH");
    expect(closeCalls.length).toBe(0);

    // Actions should not include auto-close
    expect(responseBody.actions).not.toContain("auto-close");
    expect(responseBody.actions).toContain("label");
    expect(responseBody.actions).toContain("comment");

    // Check run should NOT be failure
    const checkCalls = findCalls(calls, "/check-runs", "POST");
    expect((checkCalls[0].body as { conclusion: string }).conclusion).not.toBe("failure");
  });

  // -------------------------------------------------------------------------
  // Test 7: Auto-close works on high confidence (end-to-end)
  // -------------------------------------------------------------------------

  it("auto-closes PR on high confidence when config requires it", async () => {
    const configYaml = `
version: 1
warning_mode:
  warning_period_days: 0
on_ai_detected:
  confidence_high:
    - auto-close
`;

    const payload = makePRPayload();
    const { responseBody, calls } = await sendWebhook(payload, {
      commits: [
        makeGitHubCommit("c1", "feat: ai code\n\nCo-Authored-By: Claude <noreply@anthropic.com>"),
      ],
      files: [makeGitHubFile("src/app.ts")],
      configYaml,
    });

    expect(responseBody.confidence).toBe("high");

    // PR was closed
    const closeCalls = findCalls(calls, "/pulls/42", "PATCH");
    expect(closeCalls.length).toBe(1);
    expect((closeCalls[0].body as { state: string }).state).toBe("closed");

    // Comment explains auto-close
    const commentCalls = findCalls(calls, "/comments", "POST");
    const commentBody = (commentCalls[0].body as { body: string }).body;
    expect(commentBody).toContain("PR Auto-Closed");
    expect(commentBody).toContain("not a judgment");

    // Check run is failure
    const checkCalls = findCalls(calls, "/check-runs", "POST");
    expect((checkCalls[0].body as { conclusion: string }).conclusion).toBe("failure");
  });

  // -------------------------------------------------------------------------
  // Test 8: Relaxed paths bypass all enforcement
  // -------------------------------------------------------------------------

  it("skips all actions when all changed files are in relaxed paths", async () => {
    const configYaml = `
version: 1
warning_mode:
  warning_period_days: 0
relaxed_paths:
  - "docs/**"
  - "*.md"
`;

    const payload = makePRPayload();
    const { responseBody, calls } = await sendWebhook(payload, {
      commits: [
        makeGitHubCommit("c1", "docs: update\n\nCo-Authored-By: Claude <noreply@anthropic.com>"),
      ],
      files: [
        makeGitHubFile("docs/guide.md"),
        makeGitHubFile("README.md"),
      ],
      configYaml,
    });

    expect(responseBody.confidence).toBe("high");
    expect(responseBody.actions).toEqual([]);

    // No labels, no comments (only the check run which is always created)
    const labelCalls = findCalls(calls, "/labels", "POST");
    expect(labelCalls.length).toBe(0);

    const commentCalls = findCalls(calls, "/comments", "POST");
    expect(commentCalls.length).toBe(0);

    // Check run still created (always)
    const checkCalls = findCalls(calls, "/check-runs", "POST");
    expect(checkCalls.length).toBe(1);
  });

  // -------------------------------------------------------------------------
  // Test 9: Synchronize event updates comment instead of duplicating
  // -------------------------------------------------------------------------

  it("does not auto-close on synchronize even with auto-close action", async () => {
    const configYaml = `
version: 1
warning_mode:
  warning_period_days: 0
on_ai_detected:
  confidence_high:
    - auto-close
`;

    const payload = makePRPayload({ action: "synchronize" });
    const { calls } = await sendWebhook(payload, {
      commits: [
        makeGitHubCommit("c1", "feat: updated\n\nCo-Authored-By: Claude <noreply@anthropic.com>"),
      ],
      files: [makeGitHubFile("src/app.ts")],
      configYaml,
    });

    // PR should NOT be closed on synchronize
    const closeCalls = findCalls(calls, "/pulls/42", "PATCH");
    expect(closeCalls.length).toBe(0);
  });

  // -------------------------------------------------------------------------
  // Test 10: Webhook signature verification rejects bad signatures
  // -------------------------------------------------------------------------

  it("rejects webhooks with invalid signatures", async () => {
    const { mockFetch } = createGitHubMock({
      commits: [],
      files: [],
      configYaml: null,
    });
    globalThis.fetch = mockFetch;

    const body = JSON.stringify(makePRPayload());

    const request = new Request("https://bot.example.com/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-github-event": "pull_request",
        "x-hub-signature-256": "sha256=0000000000000000000000000000000000000000000000000000000000000000",
        "x-github-delivery": "test-delivery-456",
      },
      body,
    });

    const response = await worker.fetch(request, env);
    expect(response.status).toBe(401);

    // No GitHub API calls should have been made
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
