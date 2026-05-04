// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock the handler module before importing the worker
vi.mock("../src/handler.js", () => ({
  handlePullRequest: vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ message: "PR processed" }), { status: 200 }),
  ),
}));

// Mock the webhook module
vi.mock("../src/webhook.js", () => ({
  verifyWebhookSignature: vi.fn().mockResolvedValue(true),
}));

import { handlePullRequest } from "../src/handler.js";
import worker from "../src/index.js";
import { verifyWebhookSignature } from "../src/webhook.js";

const env = {
  APP_ID: "12345",
  PRIVATE_KEY: "fake-key",
  WEBHOOK_SECRET: "test-secret",
};

function makeRequest(
  method: string,
  body: string,
  headers: Record<string, string> = {},
): Request {
  return new Request("https://example.com/webhook", {
    method,
    headers: {
      "x-github-event": "pull_request",
      "x-hub-signature-256": "sha256=abc",
      "x-github-delivery": "delivery-123",
      "Content-Type": "application/json",
      ...headers,
    },
    body,
  });
}

describe("Worker entry point", () => {
  beforeEach(() => {
    vi.mocked(verifyWebhookSignature).mockResolvedValue(true);
    vi.mocked(handlePullRequest).mockResolvedValue(
      new Response(JSON.stringify({ message: "PR processed" }), { status: 200 }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects non-POST requests", async () => {
    const req = new Request("https://example.com/webhook", { method: "GET" });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(405);
  });

  it("rejects requests missing webhook headers", async () => {
    const req = new Request("https://example.com/webhook", {
      method: "POST",
      body: "{}",
    });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(400);
  });

  it("rejects invalid signatures", async () => {
    vi.mocked(verifyWebhookSignature).mockResolvedValueOnce(false);

    const req = makeRequest("POST", "{}");
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(401);
  });

  it("responds to ping events", async () => {
    const req = makeRequest("POST", '{"zen":"something"}', {
      "x-github-event": "ping",
    });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { message: string };
    expect(body).toEqual({ message: "pong" });
  });

  it("ignores unhandled PR actions", async () => {
    const payload = JSON.stringify({ action: "closed", number: 1 });
    const req = makeRequest("POST", payload);
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { message: string };
    expect(body.message).toContain("Ignored PR action");
  });

  it("delegates opened PRs to handlePullRequest", async () => {
    const payload = JSON.stringify({
      action: "opened",
      number: 42,
      installation: { id: 1 },
      repository: { owner: { login: "owner" }, name: "repo", full_name: "owner/repo" },
      pull_request: {
        number: 42,
        title: "Test PR",
        body: null,
        head: { sha: "abc", ref: "feature" },
        base: { sha: "def", ref: "main" },
        user: { login: "contributor" },
      },
    });
    const req = makeRequest("POST", payload);
    const res = await worker.fetch(req, env);

    expect(res.status).toBe(200);
    expect(handlePullRequest).toHaveBeenCalledOnce();
  });

  it("delegates synchronize PRs to handlePullRequest", async () => {
    const payload = JSON.stringify({
      action: "synchronize",
      number: 10,
      installation: { id: 1 },
      repository: { owner: { login: "o" }, name: "r", full_name: "o/r" },
      pull_request: {
        number: 10,
        title: "Test",
        body: null,
        head: { sha: "a", ref: "b" },
        base: { sha: "c", ref: "main" },
        user: { login: "u" },
      },
    });
    const req = makeRequest("POST", payload);
    await worker.fetch(req, env);

    expect(handlePullRequest).toHaveBeenCalledOnce();
  });

  it("ignores unknown event types", async () => {
    const req = makeRequest("POST", "{}", {
      "x-github-event": "issues",
    });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { message: string };
    expect(body.message).toContain("Ignored event");
  });
});
