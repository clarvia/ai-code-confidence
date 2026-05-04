# ADR-006: Build on Agent Trace, Don't Compete With It

**Date:** 2026-04-01
**Status:** Accepted
**Context:** Competitive research (TAT-002) revealed that Agent Trace — an open provenance standard backed by Cursor, Cognition AI, Vercel, Cloudflare, Google Jules, Amp, and OpenCode — already exists as an RFC (Jan 29, 2026). Git AI also exists as a git-native provenance capture tool. Both handle the "capture" side of provenance.
**Decision:** Do not build our own provenance capture mechanism. Consume Agent Trace data and Git AI data as inputs to our policy engine. Our product is the governance layer — "what to do with provenance data" — not the data capture layer.
**Consequences:** 
- Epic 1 (Provenance MVP) shifts from building capture to building consumption + governance
- TAT-003 (provenance signal taxonomy) becomes "Agent Trace + Git AI integration spec" not "design our own format"
- We depend on Agent Trace adoption, but it's backed by the major tools (Cursor, Cognition, Google Jules) so this is a safe bet
- Our differentiator sharpens: we're the only tool that connects provenance signals to graduated enforcement
- Risk: if Agent Trace stalls, we need a fallback (basic commit trailer parsing)
