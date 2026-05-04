// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { verifyWebhookSignature } from "../src/webhook.js";

async function sign(payload: string, secret: string): Promise<string> {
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

describe("verifyWebhookSignature", () => {
  const secret = "test-webhook-secret";
  const payload = '{"action":"opened","number":1}';

  it("accepts a valid signature", async () => {
    const sig = await sign(payload, secret);
    expect(await verifyWebhookSignature(payload, sig, secret)).toBe(true);
  });

  it("rejects a wrong signature", async () => {
    const sig = await sign(payload, "wrong-secret");
    expect(await verifyWebhookSignature(payload, sig, secret)).toBe(false);
  });

  it("rejects a signature without sha256= prefix", async () => {
    expect(await verifyWebhookSignature(payload, "not-a-sig", secret)).toBe(false);
  });

  it("rejects a tampered payload", async () => {
    const sig = await sign(payload, secret);
    const tampered = '{"action":"opened","number":999}';
    expect(await verifyWebhookSignature(tampered, sig, secret)).toBe(false);
  });

  it("handles empty payload", async () => {
    const sig = await sign("", secret);
    expect(await verifyWebhookSignature("", sig, secret)).toBe(true);
  });
});
