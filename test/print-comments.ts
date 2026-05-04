/**
 * Run the full pipeline for each scenario and print the PR comments
 * a human would see. This is not a test — it's a visual preview.
 *
 * Usage: npx tsx test/print-comments.ts
 */

import { DEFAULT_CONFIG, getWarningDaysRemaining, parseConfig } from "../src/config.js";
import { evaluatePolicy } from "../src/policy.js";
import { detectProvenance } from "../src/provenance.js";
import type { AgentTraceRecord, Config, GitHubCommit, PolicyDecision } from "../src/types.js";

// -- Helpers ---------------------------------------------------------------

function makeCommit(sha: string, message: string, date = "2026-03-15T10:00:00Z"): GitHubCommit {
  return {
    sha,
    commit: {
      message,
      author: { name: "Test User", email: "test@example.com", date },
      committer: { name: "Test User", email: "test@example.com", date },
    },
    author: { login: "contributor" },
  };
}

// -- Comment builders (copied from actions.ts since they're not exported) --
// We'll reconstruct them inline to avoid import issues.

function formatSignalLines(signals: PolicyDecision["provenance"]["signals"]): string {
  if (signals.length === 0) return "- No signals detected";
  return signals
    .map((s) => {
      const commitInfo =
        s.commits.length > 0
          ? ` (${s.commits.length} commit${s.commits.length === 1 ? "" : "s"})`
          : "";
      const icon = s.confidence === "high" ? "\u2713" : "\u25CB";
      return `- ${icon} \`${s.value}\`${commitInfo}`;
    })
    .join("\n");
}

function formatToolName(tool: string): string {
  const names: Record<string, string> = {
    "claude-code": "Claude Code",
    cursor: "Cursor",
    copilot: "GitHub Copilot",
    windsurf: "Windsurf",
    aider: "Aider",
    codex: "OpenAI Codex",
    unknown: "Unknown",
  };
  return names[tool] ?? tool;
}

const FOOTER = `*[AI Code Confidence](https://clarvia.dev/ai-code-confidence) by [Clarvia](https://clarvia.dev). Configured per repo via \`.aicontrib.yml\`.*`;

function buildProvenanceSection(decision: PolicyDecision): string {
  const { provenance } = decision;
  if (provenance.confidence === "none") {
    return `## AI Contribution Policy

This project uses [AI Code Confidence](https://clarvia.dev/ai-code-confidence) to help manage AI-assisted contributions.

**Provenance signals: NONE DETECTED**

This does not mean no AI was used — it means no markers were found.
Your project's policy may require disclosure. See contributing guidelines.`;
  }
  const confidenceLabel = provenance.confidence.toUpperCase();
  const toolLine =
    provenance.tool !== "unknown"
      ? `Tool: ${formatToolName(provenance.tool)}${provenance.model ? ` | Model: ${provenance.model}` : ""}`
      : "";
  return `## AI Contribution Policy

This project uses [AI Code Confidence](https://clarvia.dev/ai-code-confidence) to help manage AI-assisted contributions.

**Provenance signals detected:**
${formatSignalLines(provenance.signals)}

**AI involvement: ${confidenceLabel} CONFIDENCE**
${toolLine}

**What this means:**
This project welcomes AI-assisted contributions that meet quality standards.`;
}

function buildComment(decision: PolicyDecision, config: Config): string {
  const actionTypes = new Set(decision.actions.map((a) => a.type));

  // Warning mode
  if (decision.warningMode && decision.actions.some((a) => a.type !== "label")) {
    const daysLeft = decision.warningDaysRemaining ?? config.warning_mode.warning_period_days;
    const actionSummary = decision.actions.map((a) => {
      if (a.type === "label" && a.label) return `Label: \`${a.label}\``;
      return a.type;
    });
    const sections: string[] = [];
    sections.push(`## AI Code Confidence — Warning Mode (${daysLeft} day${daysLeft === 1 ? "" : "s"} remaining)

This project uses [AI Code Confidence](https://clarvia.dev/ai-code-confidence) to help manage AI-assisted contributions. Enforcement is not yet active.`);
    if (decision.provenance.signals.length > 0) {
      sections.push(`**Provenance signals detected:**
${formatSignalLines(decision.provenance.signals)}

**AI involvement: ${decision.confidence.toUpperCase()} CONFIDENCE**`);
    } else {
      sections.push(`**Provenance signals: NONE DETECTED**`);
    }
    sections.push(`**This PR would trigger:**
${actionSummary.map((a) => `- ${a}`).join("\n")}

No action required now. Enforcement begins after the warning period ends.`);
    if (decision.sensitiveFilesMatched.length > 0) {
      sections.push(`**Sensitive files detected:**
${decision.sensitiveFilesMatched.map((f) => `- \`${f}\``).join("\n")}`);
    }
    sections.push(FOOTER);
    return sections.join("\n\n");
  }

  // Auto-close
  if (actionTypes.has("auto-close")) {
    return `## PR Auto-Closed: AI Contribution Policy

This project's policy auto-closes PRs with high-confidence AI provenance signals.
This is not a judgment on AI-assisted development — it reflects this project's
current contribution policy.

**What you can do:**
1. Open an issue first to discuss your proposed change
2. If accepted, mention in the PR that you've been approved to contribute
3. Include the attestation checklist in your PR description

[Read the full contribution policy](.aicontrib.yml)

---
${FOOTER}`;
  }

  // Normal
  const sections: string[] = [];
  sections.push(buildProvenanceSection(decision));
  if (actionTypes.has("request-disclosure")) {
    sections.push(`### Disclosure Requested

This project's policy requests that contributors disclose AI tool usage.

**Please respond to this comment with:**
1. Which AI tool(s) you used (if any)
2. How you reviewed and tested the AI-generated code
3. Whether you understand the code well enough to maintain it

This is not a judgment on AI-assisted development — it helps maintainers understand the contribution and provide appropriate review.`);
  }
  if (actionTypes.has("require-attestation")) {
    const checklist = config.attestation.checklist.map((item) => `- [ ] ${item}`).join("\n");
    let section = `### Attestation Required

This project's policy requires an attestation for AI-assisted contributions.

**To proceed, please complete the attestation checklist below:**

${checklist}`;
    if (config.attestation.require_description) {
      section += `

**Describe your review process:**
> (Please edit this comment or reply with a brief description of how you reviewed and tested this code)`;
    }
    sections.push(section);
  }
  if (actionTypes.has("request-changes")) {
    const checklist = config.attestation.checklist.map((item) => `- [ ] ${item}`).join("\n");
    sections.push(`### Changes Requested: Sensitive Files

This PR modifies files in security-sensitive paths. This project's policy requires additional review for AI-assisted changes to these files.

**Sensitive files in this PR:**
${decision.sensitiveFilesMatched.map((f) => `- \`${f}\``).join("\n")}

**Required before merge:**
${checklist}
- [ ] Changes to sensitive files have been individually reviewed
- [ ] Security implications have been considered`);
  }
  sections.push(FOOTER);
  return sections.join("\n\n---\n\n");
}

// -- Scenarios -------------------------------------------------------------

function divider(title: string) {
  console.log("\n" + "=".repeat(72));
  console.log(`  SCENARIO: ${title}`);
  console.log("=".repeat(72));
}

function printResult(decision: PolicyDecision, config: Config, extras?: string) {
  const labels = decision.actions.filter((a) => a.type === "label").map((a) => a.label);
  const checkConclusion = decision.warningMode
    ? (decision.confidence === "none" ? "success" : "neutral")
    : decision.actions.some((a) => a.type === "auto-close")
      ? "failure"
      : decision.actions.some((a) => a.type === "require-attestation" || a.type === "request-changes")
        ? "action_required"
        : decision.confidence === "none"
          ? "success"
          : "neutral";

  console.log(`\n  Confidence: ${decision.confidence}`);
  console.log(`  Labels added: ${labels.length > 0 ? labels.join(", ") : "(none)"}`);
  console.log(`  Check run: ${checkConclusion}`);
  console.log(`  Warning mode: ${decision.warningMode ? `yes (${decision.warningDaysRemaining} days left)` : "no"}`);
  if (extras) console.log(`  ${extras}`);
  console.log(`\n${"─".repeat(72)}`);
  console.log("  PR COMMENT:");
  console.log("─".repeat(72));
  const comment = buildComment(decision, config);
  // Indent each line for readability
  console.log(comment.split("\n").map((l) => `  ${l}`).join("\n"));
  console.log("─".repeat(72));
}

// Scenario 1: Claude Code commit trailers
divider("PR with Claude Code commit trailers (high confidence)");
{
  const commits = [
    makeCommit("abc123", "feat: add user authentication middleware\n\nGenerated with Claude Code\n\nCo-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>"),
    makeCommit("def456", "test: add auth tests"),
  ];
  const config = parseConfig("version: 1\nwarning_mode:\n  warning_period_days: 0\n");
  const provenance = detectProvenance(commits, "feature/auth");
  const decision = evaluatePolicy(config, provenance, ["src/auth/middleware.ts", "test/auth.test.ts"]);
  printResult(decision, config);
}

// Scenario 2: No AI signals
divider("Normal PR with no AI signals");
{
  const commits = [
    makeCommit("111", "feat: add user profile page"),
    makeCommit("222", "fix: handle empty username"),
  ];
  const config = parseConfig("version: 1\nwarning_mode:\n  warning_period_days: 0\n");
  const provenance = detectProvenance(commits, "feature/user-profile");
  const decision = evaluatePolicy(config, provenance, ["src/profile.ts", "src/utils.ts"]);
  printResult(decision, config);
}

// Scenario 3: Medium confidence (branch name heuristic)
divider("PR from codex- branch (medium confidence, L2 heuristic)");
{
  const commits = [
    makeCommit("333", "fix: resolve null pointer in parser"),
  ];
  const config = parseConfig("version: 1\nwarning_mode:\n  warning_period_days: 0\n");
  const provenance = detectProvenance(commits, "codex-fix-parser");
  const decision = evaluatePolicy(config, provenance, ["src/parser.ts"]);
  printResult(decision, config);
}

// Scenario 4: Sensitive file escalation
divider("AI-generated PR touching sensitive auth files");
{
  const commits = [
    makeCommit("444", "feat: update JWT validation\n\nCo-Authored-By: Claude Opus 4.5 <noreply@anthropic.com>"),
  ];
  const configYaml = `
version: 1
warning_mode:
  warning_period_days: 0
sensitive_paths:
  - "src/auth/**"
  - "*.sql"
  - "db/migrations/**"
on_ai_detected_sensitive:
  confidence_high:
    - label: ai-assisted-sensitive
    - request-changes
    - require-attestation
attestation:
  checklist:
    - "I have reviewed all AI-generated code in this PR"
    - "I have tested the changes locally"
    - "I understand the code well enough to maintain it"
    - "I have checked for security implications"
  require_description: true
`;
  const config = parseConfig(configYaml);
  const provenance = detectProvenance(commits, "feature/jwt-update");
  const decision = evaluatePolicy(config, provenance, [
    "src/auth/jwt.ts",
    "src/auth/middleware.ts",
    "src/utils.ts",
  ]);
  printResult(decision, config);
}

// Scenario 5: Warning mode (fresh install)
divider("Warning mode — fresh install, 30 days remaining");
{
  const commits = [
    makeCommit("555", "feat: add payments\n\nCo-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>"),
  ];
  const configYaml = `
version: 1
warning_mode:
  warning_period_days: 30
on_ai_detected:
  confidence_high:
    - label: ai-assisted
    - comment
    - require-attestation
`;
  const config = parseConfig(configYaml);
  const provenance = detectProvenance(commits, "feature/payments");
  const decision = evaluatePolicy(config, provenance, ["src/payments.ts"]);
  printResult(decision, config);
}

// Scenario 6: Auto-close
divider("Auto-close PR (high confidence, strict policy)");
{
  const commits = [
    makeCommit("666", "feat: rewrite core\n\nGenerated with Claude Code\n\nCo-Authored-By: Claude <noreply@anthropic.com>"),
  ];
  const configYaml = `
version: 1
warning_mode:
  warning_period_days: 0
on_ai_detected:
  confidence_high:
    - auto-close
`;
  const config = parseConfig(configYaml);
  const provenance = detectProvenance(commits, "feature/rewrite");
  const decision = evaluatePolicy(config, provenance, ["src/core.ts"]);
  printResult(decision, config, "PR is CLOSED");
}

// Scenario 7: Agent Trace
divider("Agent Trace from Cursor (high confidence, line-level attribution)");
{
  const commits = [makeCommit("777", "feat: new API endpoint")];
  const agentTrace: AgentTraceRecord = {
    version: "0.1",
    id: "trace-abc123",
    files: [
      {
        path: "src/api.ts",
        conversations: [
          {
            contributor: { type: "ai", model_id: "anthropic/claude-opus-4-5" },
            ranges: [{ start_line: 10, end_line: 50 }],
          },
        ],
      },
      {
        path: "src/routes.ts",
        conversations: [
          {
            contributor: { type: "mixed", model_id: "anthropic/claude-opus-4-5" },
            ranges: [{ start_line: 1, end_line: 20 }],
          },
        ],
      },
    ],
    tool: { name: "cursor", version: "2.4.0" },
  };
  const config = parseConfig("version: 1\nwarning_mode:\n  warning_period_days: 0\n");
  const provenance = detectProvenance(commits, "feature/api", [agentTrace]);
  const decision = evaluatePolicy(config, provenance, ["src/api.ts", "src/routes.ts"]);
  printResult(decision, config);
}

// Scenario 8: Relaxed paths — all docs
divider("All files in relaxed paths (docs only)");
{
  const commits = [
    makeCommit("888", "docs: update guide\n\nCo-Authored-By: Claude <noreply@anthropic.com>"),
  ];
  const configYaml = `
version: 1
warning_mode:
  warning_period_days: 0
relaxed_paths:
  - "docs/**"
  - "*.md"
`;
  const config = parseConfig(configYaml);
  const provenance = detectProvenance(commits, "docs/update-guide");
  const decision = evaluatePolicy(config, provenance, ["docs/guide.md", "README.md"]);
  console.log(`\n  Confidence: ${decision.confidence}`);
  console.log(`  Actions: ${decision.actions.length === 0 ? "(none — all files relaxed)" : decision.actions.map((a) => a.type).join(", ")}`);
  console.log(`\n${"─".repeat(72)}`);
  console.log("  PR COMMENT: (none posted — all files in relaxed paths)");
  console.log("─".repeat(72));
}

console.log("\n");
