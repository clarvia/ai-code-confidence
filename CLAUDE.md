# AI Code Confidence

Open source governance for AI-generated code.

## What this is

A free GitHub App that helps maintainers manage AI-assisted contributions. The bot detects AI provenance signals (commit trailers, branch heuristics, Agent Trace files) and applies graduated policy per a repo's `.aicontrib.yml`: labels, comments, optional disclosure or attestation. Stateless: no database, all state lives in GitHub (labels, comments, checks).

## Stack

- TypeScript on Cloudflare Workers
- Vitest for tests
- ESLint + Prettier
- AGPL-3.0

Local dev: `npm install`, then `npm test` (137 tests should pass).

## Key files

- `src/index.ts` — Worker entry point, request routing
- `src/webhook.ts` — GitHub webhook signature verification
- `src/auth.ts` — GitHub App JWT and installation token flow
- `src/handler.ts` — Pull request event pipeline
- `src/provenance.ts` — Signal detection (8 detector types)
- `src/policy.ts` — Decision engine: signals + config + changed files → action list
- `src/actions.ts` — Apply labels, post comments, set check runs
- `src/config.ts` — `.aicontrib.yml` parser + glob matching
- `src/github.ts` — GitHub REST API client
- `src/types.ts` — Type definitions

## Read first

- `docs/planning/oss-bot-spec.md` — full feature specs, config schema, architecture
- `docs/planning/provenance-signals.md` — signals per tool, Agent Trace schema
- `docs/planning/decisions/` — eight ADRs that constrain this project

## Architecture constraints

These are not preferences. They are deliberate scope decisions that the project will not relitigate without an ADR.

- **Build on Agent Trace** (ADR-006). Consume the open standard for AI provenance. Do not invent a competing format.
- **Stateless** (ADR-005, the full version of v1). No database. All state lives in GitHub: labels, comments, checks, the `.aicontrib.yml` config in user repos. Workers KV is acceptable for caching only.
- **Do not build a code reviewer.** Tools like CodeRabbit and Qodo review code quality. AI Code Confidence governs provenance and policy. They are complementary.
- **Do not add telemetry** (ADR-005). Zero data collection beyond what GitHub itself sends via webhook.
- **Do not detect AI code via ML.** Only explicit, opt-in signals (commit trailers, Agent Trace files) and clearly documented heuristics (branch names, burst commits). No probabilistic content detection. False positives erode maintainer trust faster than missed AI catches.
- **Positive framing.** "Confidence" not "quarantine." The bot helps maintainers triage, it does not gate-keep AI use. Comments and labels respect this.
- **30-day warning mode by default** (ADR-002). New installs run in observe-only mode for 30 days. Comments show what enforcement would do; labels still apply; nothing blocks. This is a feature of the bot, not a configuration.
- **Medium-confidence signals never trigger hard enforcement** (`policy.ts` safety invariant). Branch names and burst commits cannot cause `auto-close` or `request-changes`. Only L1 markers can. This is enforced in code; it is not configurable.

## Voice in user-facing content

- No em dashes in PR comments, README, or docs. Use commas, periods, colons, or parentheses.
- Author byline on public content: "Clarvia Team."
- Footer link in PR comments: `clarvia.dev/ai-code-confidence` (the canonical product page).

## Contributing

Contributions welcome. See `CONTRIBUTING.md` (when present) for the process. Until then: open an issue first to discuss non-trivial changes.

## License

AGPL-3.0 for the core engine. Client tools and SDKs released separately may use Apache-2.0 where noted in their headers.
