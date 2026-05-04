// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 AI Code Confidence contributors

/**
 * Verify a GitHub webhook signature using Web Crypto API.
 * Works in Cloudflare Workers (no Node.js crypto needed).
 */
export async function verifyWebhookSignature(
  payload: string,
  signatureHeader: string,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader.startsWith("sha256=")) {
    return false;
  }

  const signature = signatureHeader.slice("sha256=".length);

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const signed = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  const expected = hexEncode(signed);

  return timingSafeEqual(expected, signature);
}

function hexEncode(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Constant-time string comparison to prevent timing attacks.
 * Always compares the full length of the expected string to avoid leaking length info.
 */
function timingSafeEqual(a: string, b: string): boolean {
  const lenA = a.length;
  const lenB = b.length;
  // Always iterate over the expected (a) length to avoid leaking via timing.
  // If lengths differ the result is forced to non-zero at the end.
  let result = lenA ^ lenB;
  for (let i = 0; i < lenA; i++) {
    // When b is shorter, read index 0 to keep constant work — the length
    // mismatch already guarantees result !== 0.
    result |= a.charCodeAt(i) ^ b.charCodeAt(i % (lenB || 1));
  }
  return result === 0;
}
