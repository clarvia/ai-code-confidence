// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createAppJwt } from "../src/auth.js";

/**
 * Test RSA key pair generated for testing only — not used anywhere real.
 * This is a 2048-bit PKCS#8 PEM key.
 */
async function generateTestKeyPem(): Promise<string> {
  const keyPair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;

  const exported = (await crypto.subtle.exportKey("pkcs8", keyPair.privateKey)) as ArrayBuffer;
  const b64 = btoa(String.fromCharCode(...new Uint8Array(exported)));
  const lines = b64.match(/.{1,64}/g)!.join("\n");
  return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----`;
}

describe("createAppJwt", () => {
  it("produces a valid JWT with three dot-separated parts", async () => {
    const pem = await generateTestKeyPem();
    const jwt = await createAppJwt("12345", pem);

    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);
  });

  it("includes correct header with RS256 algorithm", async () => {
    const pem = await generateTestKeyPem();
    const jwt = await createAppJwt("12345", pem);

    const header = JSON.parse(atob(jwt.split(".")[0].replace(/-/g, "+").replace(/_/g, "/")));
    expect(header).toEqual({ alg: "RS256", typ: "JWT" });
  });

  it("includes correct payload with issuer and timestamps", async () => {
    const pem = await generateTestKeyPem();
    const now = Math.floor(Date.now() / 1000);
    const jwt = await createAppJwt("99999", pem);

    const payloadB64 = jwt.split(".")[1];
    // Pad base64url back to base64
    const padded = payloadB64.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(padded));

    expect(payload.iss).toBe("99999");
    expect(payload.iat).toBeGreaterThanOrEqual(now - 120);
    expect(payload.iat).toBeLessThanOrEqual(now);
    expect(payload.exp).toBeGreaterThan(now);
    expect(payload.exp).toBeLessThanOrEqual(now + 660); // 10min + 60s skew
  });

  it("produces a verifiable signature", async () => {
    const keyPair = (await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;

    const exported = (await crypto.subtle.exportKey("pkcs8", keyPair.privateKey)) as ArrayBuffer;
    const b64 = btoa(String.fromCharCode(...new Uint8Array(exported)));
    const lines = b64.match(/.{1,64}/g)!.join("\n");
    const pem = `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----`;

    const jwt = await createAppJwt("12345", pem);
    const [headerB64, payloadB64, sigB64] = jwt.split(".");

    const signingInput = `${headerB64}.${payloadB64}`;
    const sigBytes = Uint8Array.from(
      atob(sigB64.replace(/-/g, "+").replace(/_/g, "/")),
      (c) => c.charCodeAt(0),
    );

    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      keyPair.publicKey,
      sigBytes,
      new TextEncoder().encode(signingInput),
    );
    expect(valid).toBe(true);
  });
});
