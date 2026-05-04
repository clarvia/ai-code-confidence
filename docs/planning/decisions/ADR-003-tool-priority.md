# ADR-003: Cursor + Claude Code First, Copilot Next

**Date:** 2026-04-01
**Status:** Accepted
**Context:** Which AI coding tools to support for provenance signal ingestion first?
**Decision:** Cursor and Claude Code are the v1 priority. Copilot is next. Windsurf and others follow based on demand.
**Rationale:** Cursor has the highest revenue ($2B ARR) and is the most used for vibe coding. Claude Code has the highest developer satisfaction (41% adoption, surpassing Copilot). Together they cover the power users who are generating the most AI code — the users who need provenance most. Copilot has broader adoption but less intensity per user.
**Consequences:** Provenance signal taxonomy (TAT-003) must deeply understand Cursor and Claude Code's git/commit patterns, session metadata, and any existing markers. Copilot support is Sprint 2-3 priority.
