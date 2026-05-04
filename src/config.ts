// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 AI Code Confidence contributors

import { parse as parseYaml } from "yaml";
import type { Config, GitHubFileContent, PolicyActionDef, WarningModeConfig } from "./types.js";

/**
 * Parse a raw .aicontrib.yml config string into a validated Config.
 * Returns the default config if input is null/empty.
 */
export function parseConfig(raw: string | null): Config {
  if (!raw || raw.trim() === "") {
    return DEFAULT_CONFIG;
  }

  const parsed = parseYaml(raw) as Record<string, unknown>;
  if (!parsed || typeof parsed !== "object") {
    return DEFAULT_CONFIG;
  }

  return {
    version: typeof parsed.version === "number" ? parsed.version : 1,
    warning_mode: parseWarningMode(parsed.warning_mode),
    on_ai_detected: parseOnAiDetected(parsed.on_ai_detected),
    attestation: parseAttestation(parsed.attestation),
    sensitive_paths: parseStringArray(parsed.sensitive_paths),
    on_ai_detected_sensitive: parseOnAiDetectedSensitive(parsed.on_ai_detected_sensitive),
    relaxed_paths: parseStringArray(parsed.relaxed_paths),
  };
}

/**
 * Decode a GitHubFileContent response (base64) to a string, then parse.
 */
export function parseConfigFromGitHub(file: GitHubFileContent | null): Config {
  if (!file) return DEFAULT_CONFIG;
  const decoded = atob(file.content.replace(/\n/g, ""));
  return parseConfig(decoded);
}

// ---------------------------------------------------------------------------
// Glob matching for sensitive_paths and relaxed_paths
// ---------------------------------------------------------------------------

/**
 * Check if a file path matches any of the glob patterns.
 * Supports: *, **, and simple extension matching.
 */
export function matchesAnyGlob(filePath: string, patterns: string[]): boolean {
  return patterns.some((pattern) => globMatch(filePath, pattern));
}

function globMatch(filePath: string, pattern: string): boolean {
  // If pattern starts with * and has no directory separator, match the filename
  // in any directory (like .gitignore: "*.sql" matches "db/migration.sql").
  // But exact names like "Dockerfile" should only match at the root level.
  const hasWildcard = pattern.includes("*") || pattern.includes("?");
  const matchAnywhere = hasWildcard && !pattern.includes("/");

  // Convert glob to regex
  let regexStr = matchAnywhere ? "(?:^|/)" : "^";
  let i = 0;

  while (i < pattern.length) {
    const char = pattern[i];

    if (char === "*" && pattern[i + 1] === "*") {
      // ** matches any number of directories
      if (pattern[i + 2] === "/") {
        regexStr += "(?:.+/)?";
        i += 3;
      } else {
        regexStr += ".*";
        i += 2;
      }
    } else if (char === "*") {
      // * matches anything except /
      regexStr += "[^/]*";
      i++;
    } else if (char === "?") {
      regexStr += "[^/]";
      i++;
    } else if (".()[]{}+^$|\\".includes(char)) {
      regexStr += `\\${char}`;
      i++;
    } else {
      regexStr += char;
      i++;
    }
  }

  regexStr += "$";
  return new RegExp(regexStr).test(filePath);
}

// ---------------------------------------------------------------------------
// Defaults — used when no .aicontrib.yml exists
// ---------------------------------------------------------------------------

export const DEFAULT_CONFIG: Config = {
  version: 1,
  warning_mode: {
    warning_period_days: 30,
    installed_at: null,
  },
  on_ai_detected: {
    confidence_high: [
      { type: "label", label: "ai-assisted" },
      { type: "comment" },
    ],
    confidence_medium: [
      { type: "label", label: "possibly-ai-assisted" },
      { type: "comment" },
      { type: "request-disclosure" },
    ],
    confidence_none: [{ type: "comment" }],
  },
  attestation: {
    checklist: [
      "I have reviewed all AI-generated code in this PR",
      "I have tested the changes locally",
      "I understand the code well enough to maintain it",
      "I have read the contributing guidelines",
    ],
    require_description: true,
  },
  sensitive_paths: [],
  on_ai_detected_sensitive: {
    confidence_high: [
      { type: "label", label: "ai-assisted-sensitive" },
      { type: "request-changes" },
      { type: "require-attestation" },
    ],
    confidence_medium: [
      { type: "label", label: "needs-review" },
      { type: "request-disclosure" },
      { type: "require-attestation" },
    ],
  },
  relaxed_paths: [],
};

// ---------------------------------------------------------------------------
// Internal parsing helpers
// ---------------------------------------------------------------------------

function parseWarningMode(raw: unknown): WarningModeConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_CONFIG.warning_mode;
  const obj = raw as Record<string, unknown>;
  return {
    warning_period_days:
      typeof obj.warning_period_days === "number" && obj.warning_period_days >= 0
        ? obj.warning_period_days
        : DEFAULT_CONFIG.warning_mode.warning_period_days,
    installed_at:
      typeof obj.installed_at === "string" && obj.installed_at.trim() !== ""
        ? obj.installed_at.trim()
        : null,
  };
}

/**
 * Determine if the bot is currently in its warning-only period.
 * Returns the number of days remaining, or null if not in warning mode.
 *
 * Warning mode is active when:
 * - warning_period_days > 0
 * - installed_at is set
 * - current date is within the warning window
 *
 * When installed_at is null (not yet set), the bot treats it as a fresh install
 * and reports warning mode with the full period remaining.
 */
export function getWarningDaysRemaining(
  config: WarningModeConfig,
  now: Date = new Date(),
): number | null {
  if (config.warning_period_days <= 0) return null;

  if (!config.installed_at) {
    // No install date recorded — treat as brand-new install
    return config.warning_period_days;
  }

  const installedAt = new Date(config.installed_at);
  if (isNaN(installedAt.getTime())) {
    // Invalid date — treat as fresh install
    return config.warning_period_days;
  }

  const elapsedMs = now.getTime() - installedAt.getTime();
  const elapsedDays = elapsedMs / (1000 * 60 * 60 * 24);
  const remaining = Math.ceil(config.warning_period_days - elapsedDays);

  return remaining > 0 ? remaining : null;
}

function parseOnAiDetected(
  raw: unknown,
): Config["on_ai_detected"] {
  if (!raw || typeof raw !== "object") return DEFAULT_CONFIG.on_ai_detected;
  const obj = raw as Record<string, unknown>;
  return {
    confidence_high: parseActionList(obj.confidence_high) ?? DEFAULT_CONFIG.on_ai_detected.confidence_high,
    confidence_medium: parseActionList(obj.confidence_medium) ?? DEFAULT_CONFIG.on_ai_detected.confidence_medium,
    confidence_none: parseActionList(obj.confidence_none) ?? DEFAULT_CONFIG.on_ai_detected.confidence_none,
  };
}

function parseOnAiDetectedSensitive(
  raw: unknown,
): Config["on_ai_detected_sensitive"] {
  if (!raw || typeof raw !== "object") return DEFAULT_CONFIG.on_ai_detected_sensitive;
  const obj = raw as Record<string, unknown>;
  return {
    confidence_high: parseActionList(obj.confidence_high) ?? DEFAULT_CONFIG.on_ai_detected_sensitive.confidence_high,
    confidence_medium: parseActionList(obj.confidence_medium) ?? DEFAULT_CONFIG.on_ai_detected_sensitive.confidence_medium,
  };
}

const VALID_ACTION_TYPES = new Set<string>([
  "label",
  "comment",
  "request-disclosure",
  "require-attestation",
  "request-changes",
  "auto-close",
]);

function isValidActionType(value: string): value is PolicyActionDef["type"] {
  return VALID_ACTION_TYPES.has(value);
}

function parseActionList(raw: unknown): PolicyActionDef[] | null {
  if (!Array.isArray(raw)) return null;

  const actions: PolicyActionDef[] = [];

  for (const item of raw) {
    if (typeof item === "string") {
      if (isValidActionType(item)) {
        actions.push({ type: item });
      }
      // Skip unknown action types silently — don't break on typos
      continue;
    }
    if (typeof item === "object" && item !== null) {
      const obj = item as Record<string, unknown>;
      // Handle "label: ai-assisted" shorthand
      if ("label" in obj && typeof obj.label === "string") {
        actions.push({ type: "label", label: obj.label });
        continue;
      }
      if ("type" in obj && typeof obj.type === "string" && isValidActionType(obj.type)) {
        actions.push({ type: obj.type, label: obj.label as string | undefined });
        continue;
      }
    }
    // Skip unparseable items
  }

  return actions;
}

function parseAttestation(raw: unknown): Config["attestation"] {
  if (!raw || typeof raw !== "object") return DEFAULT_CONFIG.attestation;
  const obj = raw as Record<string, unknown>;
  return {
    checklist: Array.isArray(obj.checklist)
      ? obj.checklist.filter((x): x is string => typeof x === "string")
      : DEFAULT_CONFIG.attestation.checklist,
    require_description:
      typeof obj.require_description === "boolean"
        ? obj.require_description
        : DEFAULT_CONFIG.attestation.require_description,
  };
}

function parseStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === "string");
}
