// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../src/config.js";
import { evaluatePolicy } from "../src/policy.js";
import type { Config, ProvenanceResult } from "../src/types.js";

function makeProvenance(confidence: "high" | "medium" | "none"): ProvenanceResult {
  return {
    confidence,
    tool: confidence === "none" ? "unknown" : "claude-code",
    model: confidence !== "none" ? "Sonnet 4.5" : null,
    signals:
      confidence !== "none"
        ? [
            {
              type: "commit_trailer",
              confidence,
              tool: "claude-code",
              model: "Sonnet 4.5",
              value: "Co-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>",
              commits: ["abc"],
            },
          ]
        : [],
  };
}

const configWithPaths: Config = {
  ...DEFAULT_CONFIG,
  warning_mode: { warning_period_days: 0, installed_at: null },
  sensitive_paths: ["src/auth/**", "*.sql"],
  relaxed_paths: ["docs/**", "*.md"],
};

const configWarningOff: Config = {
  ...DEFAULT_CONFIG,
  warning_mode: { warning_period_days: 0, installed_at: null },
};

describe("evaluatePolicy", () => {
  describe("with default config, no special paths", () => {
    it("returns high-confidence actions for high confidence", () => {
      const decision = evaluatePolicy(configWarningOff, makeProvenance("high"), ["src/app.ts"]);

      expect(decision.confidence).toBe("high");
      expect(decision.actions.map((a) => a.type)).toEqual(["label", "comment"]);
      expect(decision.actions[0].label).toBe("ai-assisted");
    });

    it("returns medium-confidence actions for medium confidence", () => {
      const decision = evaluatePolicy(configWarningOff, makeProvenance("medium"), ["src/app.ts"]);

      expect(decision.confidence).toBe("medium");
      expect(decision.actions.map((a) => a.type)).toEqual([
        "label",
        "comment",
        "request-disclosure",
      ]);
    });

    it("returns none-confidence actions for no signals", () => {
      const decision = evaluatePolicy(configWarningOff, makeProvenance("none"), ["src/app.ts"]);

      expect(decision.confidence).toBe("none");
      expect(decision.actions.map((a) => a.type)).toEqual(["comment"]);
    });
  });

  describe("sensitive paths", () => {
    it("escalates to sensitive actions when sensitive files changed", () => {
      const decision = evaluatePolicy(
        configWithPaths,
        makeProvenance("high"),
        ["src/auth/login.ts", "src/app.ts"],
      );

      expect(decision.sensitiveFilesMatched).toEqual(["src/auth/login.ts"]);
      expect(decision.actions.map((a) => a.type)).toEqual([
        "label",
        "request-changes",
        "require-attestation",
      ]);
      expect(decision.actions[0].label).toBe("ai-assisted-sensitive");
    });

    it("escalates for SQL files but strips hard enforcement at medium confidence", () => {
      const decision = evaluatePolicy(
        configWithPaths,
        makeProvenance("medium"),
        ["db/migration.sql"],
      );

      expect(decision.sensitiveFilesMatched).toEqual(["db/migration.sql"]);
      expect(decision.actions.map((a) => a.type)).toContain("require-attestation");
      // L2 safety: request-changes stripped because medium confidence
      expect(decision.actions.map((a) => a.type)).not.toContain("request-changes");
      expect(decision.actions.map((a) => a.type)).not.toContain("auto-close");
    });

    it("falls through to normal for 'none' confidence even with sensitive files", () => {
      const decision = evaluatePolicy(
        configWithPaths,
        makeProvenance("none"),
        ["src/auth/login.ts"],
      );

      // No special sensitive handling for "none"
      expect(decision.actions.map((a) => a.type)).toEqual(["comment"]);
    });
  });

  describe("relaxed paths", () => {
    it("skips all actions when ALL files are relaxed", () => {
      const decision = evaluatePolicy(
        configWithPaths,
        makeProvenance("high"),
        ["docs/guide.md", "README.md"],
      );

      expect(decision.actions).toEqual([]);
      expect(decision.relaxedFilesMatched).toEqual(["docs/guide.md", "README.md"]);
    });

    it("does NOT skip when some files are not relaxed", () => {
      const decision = evaluatePolicy(
        configWithPaths,
        makeProvenance("high"),
        ["docs/guide.md", "src/app.ts"],
      );

      expect(decision.actions.length).toBeGreaterThan(0);
    });
  });

  describe("L2 safety constraint", () => {
    it("strips auto-close from medium confidence even if config allows it", () => {
      const configWithAutoClose: Config = {
        ...DEFAULT_CONFIG,
        warning_mode: { warning_period_days: 0, installed_at: null },
        on_ai_detected: {
          ...DEFAULT_CONFIG.on_ai_detected,
          confidence_medium: [
            { type: "label", label: "ai-assisted" },
            { type: "auto-close" },
          ],
        },
      };

      const decision = evaluatePolicy(
        configWithAutoClose,
        makeProvenance("medium"),
        ["src/app.ts"],
      );

      expect(decision.actions.map((a) => a.type)).not.toContain("auto-close");
      expect(decision.actions.map((a) => a.type)).toContain("label");
    });

    it("strips request-changes from medium confidence even if config allows it", () => {
      const configWithRequestChanges: Config = {
        ...DEFAULT_CONFIG,
        warning_mode: { warning_period_days: 0, installed_at: null },
        on_ai_detected: {
          ...DEFAULT_CONFIG.on_ai_detected,
          confidence_medium: [
            { type: "comment" },
            { type: "request-changes" },
          ],
        },
      };

      const decision = evaluatePolicy(
        configWithRequestChanges,
        makeProvenance("medium"),
        ["src/app.ts"],
      );

      expect(decision.actions.map((a) => a.type)).not.toContain("request-changes");
      expect(decision.actions.map((a) => a.type)).toContain("comment");
    });

    it("allows auto-close for high confidence", () => {
      const configWithAutoClose: Config = {
        ...DEFAULT_CONFIG,
        warning_mode: { warning_period_days: 0, installed_at: null },
        on_ai_detected: {
          ...DEFAULT_CONFIG.on_ai_detected,
          confidence_high: [
            { type: "label", label: "ai-assisted" },
            { type: "auto-close" },
          ],
        },
      };

      const decision = evaluatePolicy(
        configWithAutoClose,
        makeProvenance("high"),
        ["src/app.ts"],
      );

      expect(decision.actions.map((a) => a.type)).toContain("auto-close");
    });

    it("strips hard enforcement from sensitive paths at medium confidence", () => {
      const configSensitive: Config = {
        ...DEFAULT_CONFIG,
        warning_mode: { warning_period_days: 0, installed_at: null },
        sensitive_paths: ["src/auth/**"],
        on_ai_detected_sensitive: {
          confidence_high: [
            { type: "request-changes" },
            { type: "require-attestation" },
          ],
          confidence_medium: [
            { type: "request-changes" },
            { type: "auto-close" },
            { type: "request-disclosure" },
          ],
        },
      };

      const decision = evaluatePolicy(
        configSensitive,
        makeProvenance("medium"),
        ["src/auth/login.ts"],
      );

      expect(decision.actions.map((a) => a.type)).not.toContain("request-changes");
      expect(decision.actions.map((a) => a.type)).not.toContain("auto-close");
      expect(decision.actions.map((a) => a.type)).toContain("request-disclosure");
    });
  });

  describe("mixed sensitive + relaxed", () => {
    it("sensitive takes precedence when both match", () => {
      const decision = evaluatePolicy(
        configWithPaths,
        makeProvenance("high"),
        ["src/auth/login.ts", "docs/guide.md"],
      );

      // Not all files are relaxed, and there's a sensitive file
      expect(decision.sensitiveFilesMatched).toEqual(["src/auth/login.ts"]);
      expect(decision.actions.map((a) => a.type)).toContain("request-changes");
    });
  });

  describe("warning mode", () => {
    it("sets warningMode=true when in warning period", () => {
      const decision = evaluatePolicy(DEFAULT_CONFIG, makeProvenance("high"), ["src/app.ts"]);

      // DEFAULT_CONFIG has warning_period_days: 30 and installed_at: null (fresh install)
      expect(decision.warningMode).toBe(true);
      expect(decision.warningDaysRemaining).toBe(30);
    });

    it("sets warningMode=false when warning period is disabled", () => {
      const decision = evaluatePolicy(configWarningOff, makeProvenance("high"), ["src/app.ts"]);

      expect(decision.warningMode).toBe(false);
      expect(decision.warningDaysRemaining).toBeNull();
    });

    it("still computes correct actions even in warning mode", () => {
      // Actions are computed normally — warning mode only affects execution
      const decision = evaluatePolicy(DEFAULT_CONFIG, makeProvenance("high"), ["src/app.ts"]);

      expect(decision.warningMode).toBe(true);
      expect(decision.actions.map((a) => a.type)).toEqual(["label", "comment"]);
    });
  });
});
