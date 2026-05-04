// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 AI Code Confidence contributors

/**
 * Cloudflare Worker environment bindings.
 * Secrets are set via `wrangler secret put`.
 */
export interface Env {
  APP_ID: string;
  PRIVATE_KEY: string;
  WEBHOOK_SECRET: string;
}

/** Subset of GitHub PR webhook payload we need. */
export interface PullRequestEvent {
  action: string;
  number: number;
  installation: { id: number };
  repository: {
    owner: { login: string };
    name: string;
    full_name: string;
  };
  pull_request: {
    number: number;
    title: string;
    body: string | null;
    head: { sha: string; ref: string };
    base: { sha: string; ref: string };
    user: { login: string };
  };
}

/** A single commit from the GitHub API. */
export interface GitHubCommit {
  sha: string;
  commit: {
    message: string;
    author: { name: string; email: string; date: string };
    committer: { name: string; email: string; date: string };
  };
  author: { login: string } | null;
}

/** GitHub check run status. */
export type CheckConclusion = "success" | "failure" | "neutral" | "action_required";

/** Parameters for creating a check run. */
export interface CreateCheckRunParams {
  owner: string;
  repo: string;
  name: string;
  head_sha: string;
  status: "completed" | "in_progress" | "queued";
  conclusion?: CheckConclusion;
  output?: {
    title: string;
    summary: string;
    text?: string;
  };
}

/** Parameters for creating a PR comment. */
export interface CreateCommentParams {
  owner: string;
  repo: string;
  issue_number: number;
  body: string;
}

/** Parameters for adding labels to an issue/PR. */
export interface AddLabelsParams {
  owner: string;
  repo: string;
  issue_number: number;
  labels: string[];
}

/** A comment on a GitHub issue/PR. */
export interface GitHubComment {
  id: number;
  body: string;
  user: { login: string; type: string } | null;
}

/** Parameters for updating an existing comment. */
export interface UpdateCommentParams {
  owner: string;
  repo: string;
  comment_id: number;
  body: string;
}

/** File content from the GitHub API. */
export interface GitHubFileContent {
  content: string;
  encoding: "base64";
  sha: string;
  path: string;
}

// ---------------------------------------------------------------------------
// Provenance detection
// ---------------------------------------------------------------------------

export type AiTool = "claude-code" | "cursor" | "copilot" | "windsurf" | "aider" | "codex" | "unknown";

export type Confidence = "high" | "medium" | "none";

export type SignalType =
  | "commit_trailer"
  | "commit_body"
  | "agent_trace"
  | "branch_name"
  | "burst_commits";

export interface ProvenanceSignal {
  type: SignalType;
  confidence: Confidence;
  tool: AiTool;
  model: string | null;
  value: string;
  commits: string[];
}

export interface ProvenanceResult {
  confidence: Confidence;
  tool: AiTool;
  model: string | null;
  signals: ProvenanceSignal[];
}

// ---------------------------------------------------------------------------
// Agent Trace JSON schema (per provenance-signals.md)
// ---------------------------------------------------------------------------

export interface AgentTraceRecord {
  version: string;
  id?: string;
  timestamp?: string;
  files: AgentTraceFile[];
  tool?: {
    name: string;
    version?: string;
  };
}

export interface AgentTraceFile {
  path: string;
  conversations?: AgentTraceConversation[];
}

export interface AgentTraceConversation {
  url?: string;
  contributor?: {
    type?: string; // "ai" | "human" | "mixed" | "unknown"
    model_id?: string; // format: "provider/model-name"
  };
  ranges?: Array<{ start_line: number; end_line: number }>;
}

// ---------------------------------------------------------------------------
// .aicontrib.yml config
// ---------------------------------------------------------------------------

export type PolicyActionType =
  | "label"
  | "comment"
  | "request-disclosure"
  | "require-attestation"
  | "request-changes"
  | "auto-close";

export interface PolicyActionDef {
  type: PolicyActionType;
  label?: string;
}

export interface AttestationConfig {
  checklist: string[];
  require_description: boolean;
}

export interface WarningModeConfig {
  /** Number of days to run in warning-only mode after install. 0 disables. */
  warning_period_days: number;
  /** ISO 8601 date when the bot was installed / config was first created. */
  installed_at: string | null;
}

export interface Config {
  version: number;
  warning_mode: WarningModeConfig;
  on_ai_detected: {
    confidence_high: PolicyActionDef[];
    confidence_medium: PolicyActionDef[];
    confidence_none: PolicyActionDef[];
  };
  attestation: AttestationConfig;
  sensitive_paths: string[];
  on_ai_detected_sensitive: {
    confidence_high: PolicyActionDef[];
    confidence_medium: PolicyActionDef[];
  };
  relaxed_paths: string[];
}

// ---------------------------------------------------------------------------
// Policy engine output
// ---------------------------------------------------------------------------

export interface PolicyDecision {
  actions: PolicyActionDef[];
  confidence: Confidence;
  provenance: ProvenanceResult;
  sensitiveFilesMatched: string[];
  relaxedFilesMatched: string[];
  /** When true, actions are informational only — no blocking, no closing. */
  warningMode: boolean;
  /** Days remaining in the warning period (null if not in warning mode). */
  warningDaysRemaining: number | null;
}

// ---------------------------------------------------------------------------
// GitHub API: list changed files
// ---------------------------------------------------------------------------

export interface PullRequestFile {
  sha: string;
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
}
