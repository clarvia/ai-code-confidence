// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  getWarningDaysRemaining,
  matchesAnyGlob,
  parseConfig,
  parseConfigFromGitHub,
} from "../src/config.js";

describe("parseConfig", () => {
  it("returns defaults for null input", () => {
    expect(parseConfig(null)).toEqual(DEFAULT_CONFIG);
  });

  it("returns defaults for empty string", () => {
    expect(parseConfig("")).toEqual(DEFAULT_CONFIG);
  });

  it("parses a minimal config", () => {
    const yaml = `
version: 1
on_ai_detected:
  confidence_high:
    - label: ai-generated
    - comment
`;
    const config = parseConfig(yaml);
    expect(config.version).toBe(1);
    expect(config.on_ai_detected.confidence_high).toEqual([
      { type: "label", label: "ai-generated" },
      { type: "comment" },
    ]);
    // Other fields fall back to defaults
    expect(config.on_ai_detected.confidence_medium).toEqual(
      DEFAULT_CONFIG.on_ai_detected.confidence_medium,
    );
  });

  it("parses sensitive_paths", () => {
    const yaml = `
version: 1
sensitive_paths:
  - "src/auth/**"
  - "*.sql"
`;
    const config = parseConfig(yaml);
    expect(config.sensitive_paths).toEqual(["src/auth/**", "*.sql"]);
  });

  it("parses relaxed_paths", () => {
    const yaml = `
version: 1
relaxed_paths:
  - "docs/**"
  - "*.md"
`;
    const config = parseConfig(yaml);
    expect(config.relaxed_paths).toEqual(["docs/**", "*.md"]);
  });

  it("parses attestation config", () => {
    const yaml = `
version: 1
attestation:
  checklist:
    - "I reviewed the code"
    - "I tested locally"
  require_description: false
`;
    const config = parseConfig(yaml);
    expect(config.attestation.checklist).toEqual(["I reviewed the code", "I tested locally"]);
    expect(config.attestation.require_description).toBe(false);
  });

  it("parses on_ai_detected_sensitive", () => {
    const yaml = `
version: 1
on_ai_detected_sensitive:
  confidence_high:
    - label: critical-ai
    - request-changes
  confidence_medium:
    - label: review-needed
`;
    const config = parseConfig(yaml);
    expect(config.on_ai_detected_sensitive.confidence_high).toEqual([
      { type: "label", label: "critical-ai" },
      { type: "request-changes" },
    ]);
  });

  it("parses a full config matching the spec", () => {
    const yaml = `
version: 1

on_ai_detected:
  confidence_high:
    - label: ai-assisted
    - comment
    - require-attestation
  confidence_medium:
    - label: possibly-ai-assisted
    - comment
    - request-disclosure
  confidence_none:
    - comment

attestation:
  checklist:
    - "I have reviewed all AI-generated code in this PR"
    - "I have tested the changes locally"
    - "I understand the code well enough to maintain it"
    - "I have read the contributing guidelines"
  require_description: true

sensitive_paths:
  - "src/auth/**"
  - "src/crypto/**"
  - "*.sql"
  - "Dockerfile"

on_ai_detected_sensitive:
  confidence_high:
    - label: ai-assisted-sensitive
    - request-changes
    - require-attestation
  confidence_medium:
    - label: needs-review
    - request-disclosure
    - require-attestation

relaxed_paths:
  - "docs/**"
  - "README.md"
  - "*.md"
  - "examples/**"
`;
    const config = parseConfig(yaml);

    expect(config.version).toBe(1);
    expect(config.on_ai_detected.confidence_high).toHaveLength(3);
    expect(config.on_ai_detected.confidence_medium).toHaveLength(3);
    expect(config.on_ai_detected.confidence_none).toHaveLength(1);
    expect(config.attestation.checklist).toHaveLength(4);
    expect(config.attestation.require_description).toBe(true);
    expect(config.sensitive_paths).toHaveLength(4);
    expect(config.on_ai_detected_sensitive.confidence_high).toHaveLength(3);
    expect(config.relaxed_paths).toHaveLength(4);
  });

  it("skips invalid action types", () => {
    const yaml = `
version: 1
on_ai_detected:
  confidence_high:
    - label: ai-assisted
    - comment
    - reqeust-disclosure
    - not-a-real-action
`;
    const config = parseConfig(yaml);
    // Should only have the 2 valid actions, typos are silently dropped
    expect(config.on_ai_detected.confidence_high).toEqual([
      { type: "label", label: "ai-assisted" },
      { type: "comment" },
    ]);
  });

  it("skips unparseable action items", () => {
    const yaml = `
version: 1
on_ai_detected:
  confidence_high:
    - comment
    - 42
    - true
`;
    const config = parseConfig(yaml);
    expect(config.on_ai_detected.confidence_high).toEqual([
      { type: "comment" },
    ]);
  });
});

describe("parseConfigFromGitHub", () => {
  it("returns defaults for null file", () => {
    expect(parseConfigFromGitHub(null)).toEqual(DEFAULT_CONFIG);
  });

  it("decodes base64 content and parses", () => {
    const yaml = "version: 1\nrelaxed_paths:\n  - docs/**\n";
    const file = {
      content: btoa(yaml),
      encoding: "base64" as const,
      sha: "abc",
      path: ".aicontrib.yml",
    };
    const config = parseConfigFromGitHub(file);
    expect(config.relaxed_paths).toEqual(["docs/**"]);
  });
});

describe("matchesAnyGlob", () => {
  it("matches ** wildcard for directories", () => {
    expect(matchesAnyGlob("src/auth/login.ts", ["src/auth/**"])).toBe(true);
    expect(matchesAnyGlob("src/auth/middleware/jwt.ts", ["src/auth/**"])).toBe(true);
    expect(matchesAnyGlob("src/api/routes.ts", ["src/auth/**"])).toBe(false);
  });

  it("matches * wildcard for extensions", () => {
    expect(matchesAnyGlob("schema.sql", ["*.sql"])).toBe(true);
    expect(matchesAnyGlob("src/db/migration.sql", ["*.sql"])).toBe(true);
    expect(matchesAnyGlob("schema.ts", ["*.sql"])).toBe(false);
  });

  it("matches exact filenames", () => {
    expect(matchesAnyGlob("Dockerfile", ["Dockerfile"])).toBe(true);
    expect(matchesAnyGlob("README.md", ["README.md"])).toBe(true);
    expect(matchesAnyGlob("src/Dockerfile", ["Dockerfile"])).toBe(false);
  });

  it("matches docs/** pattern", () => {
    expect(matchesAnyGlob("docs/guide.md", ["docs/**"])).toBe(true);
    expect(matchesAnyGlob("docs/api/reference.md", ["docs/**"])).toBe(true);
    expect(matchesAnyGlob("src/docs.ts", ["docs/**"])).toBe(false);
  });

  it("matches multiple patterns", () => {
    expect(matchesAnyGlob("README.md", ["*.md", "docs/**"])).toBe(true);
    expect(matchesAnyGlob("docs/setup.md", ["*.md", "docs/**"])).toBe(true);
    expect(matchesAnyGlob("src/main.ts", ["*.md", "docs/**"])).toBe(false);
  });

  it("handles patterns with regex metacharacters", () => {
    expect(matchesAnyGlob("src/utils/[helpers].ts", ["src/utils/[helpers].ts"])).toBe(true);
    expect(matchesAnyGlob("src/utils/helpers.ts", ["src/utils/[helpers].ts"])).toBe(false);
    expect(matchesAnyGlob("file(1).txt", ["file(1).txt"])).toBe(true);
  });

  it("returns false for empty patterns array", () => {
    expect(matchesAnyGlob("anything.ts", [])).toBe(false);
  });
});

describe("parseConfig warning_mode", () => {
  it("defaults to 30-day warning period with no install date", () => {
    const config = parseConfig(null);
    expect(config.warning_mode.warning_period_days).toBe(30);
    expect(config.warning_mode.installed_at).toBeNull();
  });

  it("parses warning_mode from YAML", () => {
    const yaml = `
version: 1
warning_mode:
  warning_period_days: 14
  installed_at: "2026-03-01T00:00:00Z"
`;
    const config = parseConfig(yaml);
    expect(config.warning_mode.warning_period_days).toBe(14);
    expect(config.warning_mode.installed_at).toBe("2026-03-01T00:00:00Z");
  });

  it("uses defaults for invalid warning_mode values", () => {
    const yaml = `
version: 1
warning_mode:
  warning_period_days: -5
  installed_at: ""
`;
    const config = parseConfig(yaml);
    expect(config.warning_mode.warning_period_days).toBe(30);
    expect(config.warning_mode.installed_at).toBeNull();
  });

  it("allows zero to disable warning mode", () => {
    const yaml = `
version: 1
warning_mode:
  warning_period_days: 0
`;
    const config = parseConfig(yaml);
    expect(config.warning_mode.warning_period_days).toBe(0);
  });
});

describe("getWarningDaysRemaining", () => {
  it("returns full period when installed_at is null (fresh install)", () => {
    const result = getWarningDaysRemaining({
      warning_period_days: 30,
      installed_at: null,
    });
    expect(result).toBe(30);
  });

  it("returns null when warning_period_days is 0 (disabled)", () => {
    const result = getWarningDaysRemaining({
      warning_period_days: 0,
      installed_at: null,
    });
    expect(result).toBeNull();
  });

  it("returns remaining days when within warning period", () => {
    const now = new Date("2026-03-15T00:00:00Z");
    const result = getWarningDaysRemaining(
      { warning_period_days: 30, installed_at: "2026-03-01T00:00:00Z" },
      now,
    );
    expect(result).toBe(16); // 30 - 14 = 16
  });

  it("returns null when warning period has elapsed", () => {
    const now = new Date("2026-04-15T00:00:00Z");
    const result = getWarningDaysRemaining(
      { warning_period_days: 30, installed_at: "2026-03-01T00:00:00Z" },
      now,
    );
    expect(result).toBeNull();
  });

  it("returns 1 on the last day of warning period", () => {
    const now = new Date("2026-03-30T12:00:00Z");
    const result = getWarningDaysRemaining(
      { warning_period_days: 30, installed_at: "2026-03-01T00:00:00Z" },
      now,
    );
    expect(result).toBe(1);
  });

  it("returns full period for invalid date string", () => {
    const result = getWarningDaysRemaining({
      warning_period_days: 30,
      installed_at: "not-a-date",
    });
    expect(result).toBe(30);
  });
});
