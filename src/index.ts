// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 AI Code Confidence contributors

import { handlePullRequest } from "./handler.js";
import type { Env, PullRequestEvent } from "./types.js";
import { verifyWebhookSignature } from "./webhook.js";

const HANDLED_PR_ACTIONS = new Set(["opened", "synchronize"]);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    const event = request.headers.get("x-github-event");
    const signature = request.headers.get("x-hub-signature-256");
    const deliveryId = request.headers.get("x-github-delivery");

    if (!event || !signature || !deliveryId) {
      return new Response("Missing required GitHub webhook headers", { status: 400 });
    }

    const body = await request.text();

    const valid = await verifyWebhookSignature(body, signature, env.WEBHOOK_SECRET);
    if (!valid) {
      return new Response("Invalid signature", { status: 401 });
    }

    if (event === "ping") {
      return new Response(JSON.stringify({ message: "pong" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (event === "pull_request") {
      const payload = JSON.parse(body) as PullRequestEvent;

      if (!HANDLED_PR_ACTIONS.has(payload.action)) {
        return new Response(
          JSON.stringify({ message: `Ignored PR action: ${payload.action}` }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return handlePullRequest(payload, env);
    }

    return new Response(
      JSON.stringify({ message: `Ignored event: ${event}` }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  },
};
