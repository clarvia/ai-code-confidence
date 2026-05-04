// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 AI Code Confidence contributors

import { getWarningDaysRemaining, matchesAnyGlob } from "./config.js";
import type { Config, PolicyActionDef, PolicyDecision, ProvenanceResult } from "./types.js";

/**
 * Evaluate provenance signals against the repo config to determine actions.
 *
 * Logic:
 * 1. Classify changed files as sensitive, relaxed, or normal.
 * 2. If ALL changed files are relaxed → no actions (early return).
 * 3. If ANY changed files are sensitive → use on_ai_detected_sensitive policy.
 * 4. Otherwise → use on_ai_detected policy.
 * 5. Select action list based on confidence level.
 */
export function evaluatePolicy(
  config: Config,
  provenance: ProvenanceResult,
  changedFiles: string[],
): PolicyDecision {
  const sensitiveFilesMatched = changedFiles.filter(
    (f) => config.sensitive_paths.length > 0 && matchesAnyGlob(f, config.sensitive_paths),
  );
  const relaxedFilesMatched = changedFiles.filter(
    (f) => config.relaxed_paths.length > 0 && matchesAnyGlob(f, config.relaxed_paths),
  );

  // If every changed file is in a relaxed path, skip enforcement
  if (relaxedFilesMatched.length === changedFiles.length && changedFiles.length > 0) {
    const warningDaysRemaining = getWarningDaysRemaining(config.warning_mode);
    return {
      actions: [],
      confidence: provenance.confidence,
      provenance,
      sensitiveFilesMatched: [],
      relaxedFilesMatched,
      warningMode: warningDaysRemaining !== null,
      warningDaysRemaining,
    };
  }

  let actions: PolicyActionDef[];

  if (sensitiveFilesMatched.length > 0) {
    // Sensitive path escalation
    actions = selectSensitiveActions(config, provenance.confidence);
  } else {
    // Normal path
    actions = selectNormalActions(config, provenance.confidence);
  }

  // Deduplicate actions by type+label
  actions = deduplicateActions(actions);

  // Safety invariant: L2 (medium confidence) signals must never trigger hard
  // enforcement actions. Only L1 (high confidence) may auto-close or request-changes.
  if (provenance.confidence === "medium") {
    actions = stripHardEnforcementActions(actions);
  }

  // Check warning mode status
  const warningDaysRemaining = getWarningDaysRemaining(config.warning_mode);
  const warningMode = warningDaysRemaining !== null;

  return {
    actions,
    confidence: provenance.confidence,
    provenance,
    sensitiveFilesMatched,
    relaxedFilesMatched,
    warningMode,
    warningDaysRemaining,
  };
}

function selectNormalActions(config: Config, confidence: string): PolicyActionDef[] {
  switch (confidence) {
    case "high":
      return config.on_ai_detected.confidence_high;
    case "medium":
      return config.on_ai_detected.confidence_medium;
    default:
      return config.on_ai_detected.confidence_none;
  }
}

function selectSensitiveActions(config: Config, confidence: string): PolicyActionDef[] {
  switch (confidence) {
    case "high":
      return config.on_ai_detected_sensitive.confidence_high;
    case "medium":
      return config.on_ai_detected_sensitive.confidence_medium;
    default:
      // No special sensitive handling for "none" — fall through to normal
      return config.on_ai_detected.confidence_none;
  }
}

/** Actions that require L1 (high confidence) signals — never triggered by heuristics alone. */
const HARD_ENFORCEMENT_ACTIONS = new Set(["auto-close", "request-changes"]);

function stripHardEnforcementActions(actions: PolicyActionDef[]): PolicyActionDef[] {
  return actions.filter((a) => !HARD_ENFORCEMENT_ACTIONS.has(a.type));
}

function deduplicateActions(actions: PolicyActionDef[]): PolicyActionDef[] {
  const seen = new Set<string>();
  return actions.filter((a) => {
    const key = a.label ? `${a.type}:${a.label}` : a.type;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
