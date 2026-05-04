// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 AI Code Confidence contributors

import type { GitHubClient } from "./github.js";
import type {
  CheckConclusion,
  Config,
  GitHubComment,
  PolicyDecision,
  ProvenanceSignal,
} from "./types.js";

/** HTML comment used to identify the bot's comment for idempotent updates. */
const BOT_MARKER = "<!-- ai-code-confidence-bot -->";

export interface ActionContext {
  owner: string;
  repo: string;
  prNumber: number;
  headSha: string;
  /** The webhook action that triggered processing (e.g. "opened", "synchronize"). */
  webhookAction: string;
}

/**
 * Execute all actions from a policy decision.
 *
 * Idempotent: if the bot has already commented on this PR, the existing
 * comment is updated rather than posting a duplicate. This handles
 * `synchronize` events (new pushes to the PR branch) gracefully.
 */
export async function executeActions(
  github: GitHubClient,
  decision: PolicyDecision,
  config: Config,
  ctx: ActionContext,
): Promise<void> {
  // Execute label actions (labels are inherently idempotent — adding an existing label is a no-op)
  // Labels still apply during warning mode (informational only).
  for (const action of decision.actions) {
    if (action.type === "label" && action.label) {
      await github.addLabels({
        owner: ctx.owner,
        repo: ctx.repo,
        issue_number: ctx.prNumber,
        labels: [action.label],
      });
    }
  }

  // Build the combined comment body from all comment-type actions.
  // Skip warning-mode comment if there are no non-label actions (nothing to warn about).
  const hasNonLabelActions = decision.actions.some((a) => a.type !== "label");
  const commentBody =
    decision.warningMode && hasNonLabelActions
      ? buildWarningModeComment(decision, config)
      : buildCombinedComment(decision, config);

  if (commentBody) {
    const markedBody = `${BOT_MARKER}\n${commentBody}`;

    // Find existing bot comment to update
    const existingComment = await findBotComment(github, ctx);

    if (existingComment) {
      await github.updateComment({
        owner: ctx.owner,
        repo: ctx.repo,
        comment_id: existingComment.id,
        body: markedBody,
      });
    } else {
      await github.createComment({
        owner: ctx.owner,
        repo: ctx.repo,
        issue_number: ctx.prNumber,
        body: markedBody,
      });
    }
  }

  // Auto-close if configured — only on the initial "opened" event, not on re-pushes.
  // Never auto-close during warning mode.
  const shouldAutoClose = decision.actions.some((a) => a.type === "auto-close");
  if (shouldAutoClose && ctx.webhookAction === "opened" && !decision.warningMode) {
    await github.closePR({ owner: ctx.owner, repo: ctx.repo, pull_number: ctx.prNumber });
  }

  // Always create a check run (check runs are per-commit, so each push gets a fresh one).
  // During warning mode, never block — always success or neutral.
  const hasBlockingAction = decision.actions.some(
    (a) => a.type === "require-attestation" || a.type === "request-changes",
  );
  const didClose = shouldAutoClose && ctx.webhookAction === "opened" && !decision.warningMode;

  let conclusion: CheckConclusion;
  if (decision.warningMode) {
    // Warning mode: never block, just inform
    conclusion = decision.confidence === "none" ? "success" : "neutral";
  } else if (didClose) {
    conclusion = "failure";
  } else if (hasBlockingAction) {
    conclusion = "action_required";
  } else if (decision.confidence === "none") {
    conclusion = "success";
  } else {
    conclusion = "neutral";
  }

  await github.createCheckRun({
    owner: ctx.owner,
    repo: ctx.repo,
    name: "ai-code-confidence",
    head_sha: ctx.headSha,
    status: "completed",
    conclusion,
    output: {
      title: decision.warningMode
        ? `Warning mode: ${checkTitle(decision)}`
        : checkTitle(decision),
      summary: buildCheckSummary(decision),
    },
  });
}

/**
 * Find an existing bot comment on the PR by looking for our marker.
 */
async function findBotComment(
  github: GitHubClient,
  ctx: ActionContext,
): Promise<GitHubComment | null> {
  const comments = await github.listComments(ctx.owner, ctx.repo, ctx.prNumber);
  return comments.find((c) => c.body.includes(BOT_MARKER)) ?? null;
}

// ---------------------------------------------------------------------------
// Combined comment builder
// ---------------------------------------------------------------------------

/**
 * Build a single combined comment from all comment-type actions.
 * Returns null if no comment actions are present.
 */
function buildCombinedComment(decision: PolicyDecision, config: Config): string | null {
  const actionTypes = new Set(decision.actions.map((a) => a.type));

  const hasComment = actionTypes.has("comment");
  const hasDisclosure = actionTypes.has("request-disclosure");
  const hasAttestation = actionTypes.has("require-attestation");
  const hasRequestChanges = actionTypes.has("request-changes");
  const hasAutoClose = actionTypes.has("auto-close");

  // If no comment-type actions, nothing to post
  if (!hasComment && !hasDisclosure && !hasAttestation && !hasRequestChanges && !hasAutoClose) {
    return null;
  }

  // Auto-close gets its own dedicated comment
  if (hasAutoClose) {
    return buildAutoCloseComment();
  }

  const sections: string[] = [];

  // Header + provenance summary (always included when any comment action is present)
  sections.push(buildProvenanceSection(decision));

  // Disclosure request section
  if (hasDisclosure) {
    sections.push(buildDisclosureSection());
  }

  // Attestation section
  if (hasAttestation) {
    sections.push(buildAttestationSection(config));
  }

  // Request changes section (sensitive files)
  if (hasRequestChanges) {
    sections.push(buildRequestChangesSection(decision, config));
  }

  sections.push(FOOTER);

  return sections.join("\n\n---\n\n");
}

// ---------------------------------------------------------------------------
// Comment sections
// ---------------------------------------------------------------------------

function buildProvenanceSection(decision: PolicyDecision): string {
  const { provenance } = decision;
  const signalLines = formatSignalLines(provenance.signals);

  if (provenance.confidence === "none") {
    return `## AI Contribution Policy

This project uses [AI Code Confidence](https://clarvia.dev/ai-code-confidence) to help manage AI-assisted contributions.

**Provenance signals: NONE DETECTED**

This does not mean no AI was used. It means no markers were found.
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
${signalLines}

**AI involvement: ${confidenceLabel} CONFIDENCE**
${toolLine}

**What this means:**
This project welcomes AI-assisted contributions that meet quality standards.`;
}

function buildDisclosureSection(): string {
  return `### Disclosure Requested

This project's policy requests that contributors disclose AI tool usage.

**Please respond to this comment with:**
1. Which AI tool(s) you used (if any)
2. How you reviewed and tested the AI-generated code
3. Whether you understand the code well enough to maintain it

This is not a judgment on AI-assisted development. It helps maintainers understand the contribution and provide appropriate review.`;
}

function buildAttestationSection(config: Config): string {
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

  return section;
}

function buildRequestChangesSection(decision: PolicyDecision, config: Config): string {
  const sensitiveList =
    decision.sensitiveFilesMatched.length > 0
      ? decision.sensitiveFilesMatched.map((f) => `- \`${f}\``).join("\n")
      : "- (none identified)";

  const checklist = config.attestation.checklist.map((item) => `- [ ] ${item}`).join("\n");

  return `### Changes Requested: Sensitive Files

This PR modifies files in security-sensitive paths. This project's policy requires additional review for AI-assisted changes to these files.

**Sensitive files in this PR:**
${sensitiveList}

**Required before merge:**
${checklist}
- [ ] Changes to sensitive files have been individually reviewed
- [ ] Security implications have been considered`;
}

function buildWarningModeComment(decision: PolicyDecision, config: Config): string {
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

function buildAutoCloseComment(): string {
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

const FOOTER = `*[AI Code Confidence](https://clarvia.dev/ai-code-confidence) by [Clarvia](https://clarvia.dev). Configured per repo via \`.aicontrib.yml\`.*`;

// ---------------------------------------------------------------------------
// Check run helpers
// ---------------------------------------------------------------------------

function checkTitle(decision: PolicyDecision): string {
  switch (decision.confidence) {
    case "high":
      return "AI provenance: high confidence";
    case "medium":
      return "AI provenance: medium confidence";
    default:
      return "AI provenance: no signals detected";
  }
}

function buildCheckSummary(decision: PolicyDecision): string {
  const { provenance, actions } = decision;

  if (provenance.confidence === "none") {
    return "No AI provenance signals detected in this PR.";
  }

  const signalCount = provenance.signals.length;
  const actionNames = actions.map((a) => a.type).join(", ");

  return `Detected ${signalCount} AI provenance signal(s) with ${provenance.confidence} confidence. Actions taken: ${actionNames || "none"}.`;
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function formatSignalLines(signals: ProvenanceSignal[]): string {
  if (signals.length === 0) {
    return "- No signals detected";
  }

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
