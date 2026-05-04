/**
 * Dryrun AICC against real commits from coderepo001/clarify.
 *
 * No GitHub API writes. Pulls real commit data via `gh api`, runs it through
 * detectProvenance + evaluatePolicy, prints what the bot WOULD do.
 *
 * Usage: npx tsx test/dryrun-clarify.ts
 */

import { execSync } from "node:child_process";
import { DEFAULT_CONFIG } from "../src/config.js";
import { evaluatePolicy } from "../src/policy.js";
import { detectProvenance } from "../src/provenance.js";
import type { GitHubCommit, PolicyDecision } from "../src/types.js";

const REPO = "coderepo001/clarify";
const BRANCH = "main";
const CHANGED_FILES = ["SKILL.md", "README.md", "LICENSE"];

function ghJson<T>(path: string): T {
  const out = execSync(`gh api ${path}`, { encoding: "utf-8" });
  return JSON.parse(out) as T;
}

function fetchCommits(): GitHubCommit[] {
  const raw = ghJson<Array<{
    sha: string;
    commit: { message: string; author: { name: string; email: string; date: string } };
  }>>(`/repos/${REPO}/commits?sha=${BRANCH}&per_page=10`);
  return raw.map((c) => ({
    sha: c.sha,
    commit: {
      message: c.commit.message,
      author: c.commit.author,
      committer: c.commit.author,
    },
    author: null,
  }));
}

function injectTrailer(commits: GitHubCommit[], trailer: string): GitHubCommit[] {
  return commits.map((c, i) =>
    i === 0
      ? { ...c, commit: { ...c.commit, message: `${c.commit.message}\n\n${trailer}` } }
      : c,
  );
}

function summarize(label: string, decision: PolicyDecision, branchOverride?: string) {
  const labels = decision.actions.filter((a) => a.type === "label").map((a) => a.label);
  const actionTypes = decision.actions.map((a) => a.type);
  const checkConclusion = decision.warningMode
    ? decision.confidence === "none" ? "success" : "neutral"
    : decision.actions.some((a) => a.type === "auto-close")
      ? "failure"
      : decision.actions.some((a) => a.type === "require-attestation" || a.type === "request-changes")
        ? "action_required"
        : decision.confidence === "none" ? "success" : "neutral";

  console.log("\n" + "=".repeat(72));
  console.log(`  VARIANT: ${label}`);
  console.log("=".repeat(72));
  if (branchOverride) console.log(`  Branch: ${branchOverride}`);
  console.log(`  Confidence:    ${decision.confidence}`);
  console.log(`  Tool:          ${decision.provenance.tool}${decision.provenance.model ? ` (${decision.provenance.model})` : ""}`);
  console.log(`  Signals:       ${decision.provenance.signals.length}`);
  for (const s of decision.provenance.signals) {
    console.log(`    - [${s.confidence}] ${s.type}: ${s.value}`);
  }
  console.log(`  Labels:        ${labels.length > 0 ? labels.join(", ") : "(none)"}`);
  console.log(`  Action types:  ${actionTypes.length > 0 ? actionTypes.join(", ") : "(none)"}`);
  console.log(`  Check run:     ${checkConclusion}`);
  console.log(`  Warning mode:  ${decision.warningMode ? `yes (${decision.warningDaysRemaining} days)` : "no"}`);
}

// Use a config with warning mode disabled so we see the eventual behaviour.
const config = { ...DEFAULT_CONFIG, warning_mode: { warning_period_days: 0, installed_at: null } };

console.log(`\nDryrun: ${REPO} (branch: ${BRANCH})\n`);
console.log(`Pretending the last ${BRANCH} commits are a single PR touching: ${CHANGED_FILES.join(", ")}`);

const commits = fetchCommits();
console.log(`\nFetched ${commits.length} real commit(s):`);
for (const c of commits) {
  const firstLine = c.commit.message.split("\n")[0];
  console.log(`  ${c.sha.slice(0, 7)}  ${firstLine}`);
}

// Variant 1: real commits, real branch — expect no signals
{
  const provenance = detectProvenance(commits, BRANCH);
  const decision = evaluatePolicy(config, provenance, CHANGED_FILES);
  summarize("Real commits, branch=main (as-is)", decision);
}

// Variant 2: same commits, but first commit has a Claude Code trailer injected
{
  const trailered = injectTrailer(
    commits,
    "Generated with Claude Code\n\nCo-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>",
  );
  const provenance = detectProvenance(trailered, BRANCH);
  const decision = evaluatePolicy(config, provenance, CHANGED_FILES);
  summarize("Same code + simulated Claude Code trailer in commit 1", decision);
}

// Variant 3: same real commits, but on a hypothetical `cursor-` branch
{
  const fakeBranch = "cursor-add-feature";
  const provenance = detectProvenance(commits, fakeBranch);
  const decision = evaluatePolicy(config, provenance, CHANGED_FILES);
  summarize("Same code on a `cursor-` branch (L2 heuristic only)", decision, fakeBranch);
}

console.log("\n");
