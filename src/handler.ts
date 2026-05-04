// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 AI Code Confidence contributors

import { executeActions } from "./actions.js";
import { getInstallationToken } from "./auth.js";
import { parseConfigFromGitHub } from "./config.js";
import { GitHubClient } from "./github.js";
import { evaluatePolicy } from "./policy.js";
import { detectProvenance, parseAgentTrace } from "./provenance.js";
import type { AgentTraceRecord, Env, PullRequestEvent } from "./types.js";

/**
 * Handle a pull_request webhook event.
 *
 * Pipeline: auth → fetch data → detect provenance → evaluate policy → execute actions.
 */
export async function handlePullRequest(event: PullRequestEvent, env: Env): Promise<Response> {
  const { repository, pull_request: pr, installation } = event;
  const owner = repository.owner.login;
  const repo = repository.name;

  try {
    // 1. Authenticate as the GitHub App installation
    const token = await getInstallationToken(installation.id, env.APP_ID, env.PRIVATE_KEY);
    const github = new GitHubClient(token);

    // 2. Fetch PR data in parallel: commits, changed files, repo config
    const [commits, files, configFile] = await Promise.all([
      github.listPRCommits(owner, repo, pr.number),
      github.listPRFiles(owner, repo, pr.number),
      github.getFileContent(owner, repo, ".aicontrib.yml", pr.base.ref),
    ]);

    // 3. Parse repo config (falls back to defaults if no .aicontrib.yml)
    const config = parseConfigFromGitHub(configFile);

    // 3b. Look for Agent Trace files in the PR and fetch their contents (in parallel)
    const agentTraceFiles = files.filter(
      (f) => f.filename.endsWith(".agent-trace.json") || f.filename === "agent-trace.json",
    );
    const agentTraceContents = await Promise.all(
      agentTraceFiles.map((f) => github.getFileContent(owner, repo, f.filename, pr.head.ref)),
    );
    const agentTraceRecords: AgentTraceRecord[] = [];
    for (const content of agentTraceContents) {
      if (content) {
        const decoded = atob(content.content.replace(/\n/g, ""));
        const record = parseAgentTrace(decoded);
        if (record) {
          agentTraceRecords.push(record);
        }
      }
    }

    // 4. Detect provenance signals from commits, branch name, and Agent Trace
    const provenance = detectProvenance(commits, pr.head.ref, agentTraceRecords);

    // 5. Evaluate policy: config + provenance + changed files → actions
    const changedFilePaths = files.map((f) => f.filename);
    const decision = evaluatePolicy(config, provenance, changedFilePaths);

    // 6. Execute actions (labels, comments, checks, etc.)
    await executeActions(github, decision, config, {
      owner,
      repo,
      prNumber: pr.number,
      headSha: pr.head.sha,
      webhookAction: event.action,
    });

    return new Response(
      JSON.stringify({
        message: "PR processed",
        pr: pr.number,
        confidence: decision.confidence,
        signals: decision.provenance.signals.length,
        actions: decision.actions.map((a) => a.type),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: message, pr: pr.number, repo: `${owner}/${repo}` }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}
