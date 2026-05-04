# ADR-002: Warnings-Only for 30 Days, Then Graduated Enforcement

**Date:** 2026-04-01
**Status:** Accepted
**Context:** Should the tool block PRs immediately on install, or start with a learning/warning period?
**Decision:** Warnings-only for the first 30 days after install. During this period, the tool reports provenance and risk signals but never blocks. After 30 days, graduated enforcement activates based on the repo's configured policy. This gives teams time to add provenance trailers, update workflows, and build trust before enforcement kicks in.
**Consequences:** Onboarding flow must clearly communicate the 30-day window. Dashboard should show "enforcement activates on <date>." Policy engine must support a "shadow mode" / "audit-only" state. Reduces uninstall risk from day-1 false positives.
