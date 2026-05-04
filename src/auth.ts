// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 AI Code Confidence contributors

import { API_VERSION, GITHUB_API, USER_AGENT } from "./constants.js";

/**
 * GitHub App authentication: JWT generation and installation token exchange.
 * Uses Web Crypto API for RSA-SHA256 signing (Cloudflare Workers compatible).
 */

/**
 * Generate a JWT for GitHub App authentication.
 * The JWT is used to exchange for an installation access token.
 */
export async function createAppJwt(appId: string, privateKeyPem: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iat: now - 60, // 60s clock skew allowance
    exp: now + 600, // 10 minute expiry (GitHub max)
    iss: appId,
  };

  const key = await importPrivateKey(privateKeyPem);

  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );

  const encodedSignature = base64url(signature);
  return `${signingInput}.${encodedSignature}`;
}

/**
 * Exchange a JWT for an installation access token.
 * Returns the token string, valid for 1 hour.
 */
export async function getInstallationToken(
  installationId: number,
  appId: string,
  privateKeyPem: string,
): Promise<string> {
  const jwt = await createAppJwt(appId, privateKeyPem);

  const response = await fetch(
    `${GITHUB_API}/app/installations/${installationId}/access_tokens`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/vnd.github+json",
        "User-Agent": USER_AGENT,
        "X-GitHub-Api-Version": API_VERSION,
      },
    },
  );

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Failed to get installation token (${response.status}): ${body}`,
    );
  }

  const data = (await response.json()) as { token: string };
  return data.token;
}

/**
 * Import a PEM-encoded RSA private key for use with Web Crypto.
 */
async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const pemContents = pem
    .replace(/-----BEGIN RSA PRIVATE KEY-----/, "")
    .replace(/-----END RSA PRIVATE KEY-----/, "")
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s/g, "");

  const binaryDer = Uint8Array.from(atob(pemContents), (c) => c.charCodeAt(0));

  // Try PKCS#8 first, fall back to PKCS#1
  try {
    return await crypto.subtle.importKey(
      "pkcs8",
      binaryDer,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch {
    // PKCS#1 keys need to be wrapped in PKCS#8 — GitHub uses PKCS#1 by default.
    // Cloudflare Workers support PKCS#8, so we wrap it.
    const pkcs8 = wrapPkcs1InPkcs8(binaryDer);
    return await crypto.subtle.importKey(
      "pkcs8",
      pkcs8,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  }
}

/**
 * Wrap a PKCS#1 RSA private key in PKCS#8 format.
 * GitHub App private keys are PKCS#1, but Web Crypto requires PKCS#8.
 */
function wrapPkcs1InPkcs8(pkcs1: Uint8Array): Uint8Array {
  // PKCS#8 header for RSA keys
  const header = new Uint8Array([
    0x30, 0x82, 0x00, 0x00, // SEQUENCE (length placeholder)
    0x02, 0x01, 0x00, // INTEGER 0 (version)
    0x30, 0x0d, // SEQUENCE
    0x06, 0x09, // OID
    0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, // rsaEncryption
    0x05, 0x00, // NULL
    0x04, 0x82, 0x00, 0x00, // OCTET STRING (length placeholder)
  ]);

  const totalLen = header.length + pkcs1.length - 4; // minus outer SEQUENCE tag+length
  const innerLen = pkcs1.length;

  // Set outer SEQUENCE length (2 bytes, big-endian)
  header[2] = (totalLen >> 8) & 0xff;
  header[3] = totalLen & 0xff;

  // Set OCTET STRING length (2 bytes, big-endian)
  header[header.length - 2] = (innerLen >> 8) & 0xff;
  header[header.length - 1] = innerLen & 0xff;

  const result = new Uint8Array(header.length + pkcs1.length);
  result.set(header);
  result.set(pkcs1, header.length);
  return result;
}

function base64url(input: string | ArrayBuffer): string {
  let b64: string;
  if (typeof input === "string") {
    b64 = btoa(input);
  } else {
    b64 = btoa(String.fromCharCode(...new Uint8Array(input)));
  }
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
