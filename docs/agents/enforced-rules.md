# Enforced rules

Which mechanism enforces each agent rule. A rule enforced only by prose depends on an agent remembering it; move it up the ladder (architecture → type → lint → test → docs) when a check can express it. The `/correct` command (in the personal Claude profile, not this repo) proposes new rows; add one whenever a rule gains or loses a check.

| Rule | Enforced by | Level |
|------|-------------|-------|
| No `db` import from `@chatbotx.io/database/client` in app code (invariant 9) | `biome.json` (`noRestrictedImports`) | lint |
| No runtime dynamic `import()` in tsdown-built code | `scripts/check-invariants.mjs` | lint |
| Log errors as `{ err }`, never `{ error }` (invariant 20) | `scripts/check-invariants.mjs` | lint |
| Derive the conversation kind, never test `sourceId` by hand (invariant 28) | `scripts/check-invariants.mjs` | lint |
| Drizzle only, no Prisma imports (invariant 8) | `scripts/check-invariants.mjs` | lint |
| New relations file is imported and spread in `relations/index.ts` (invariant 2) | `scripts/check-invariants.mjs` | lint |
| Skills have valid frontmatter, matching names, no dangling symlinks, and a row in the CLAUDE.md routing table | `scripts/check-skills.mjs` | lint |
| `.devin/` and `.github/` invariant mirrors match `AGENTS.md` | `scripts/sync-agent-instructions.mjs` (`--check`) | lint |
| `AGENTS.md` + `CLAUDE.md` stay under 24 KB | `scripts/check-context-budget.mjs` | lint |
| Schema and migration snapshots agree | `packages/database/scripts/check-schema-drift.mjs` (`db:check-drift`) | lint |
| No `git add -A`/`.`, force push, `reset --hard`, `clean -f`, `branch -D`, `checkout .` | `.claude/hooks/block-dangerous-git.mjs` | hook |
| Node-only code stays out of the builder router graph (invariant 25) | `apps/builder/__tests__/edge-instrumentation-graph.test.ts` | test |
| `User.connectionAuthorizations` never leaves the server (invariant 26) | `packages/database/__tests__/user-secret-projection.test.ts` | test |
| Columns with a TS-only default are written explicitly | `packages/database/__tests__/integration/schema-default-parity.test.ts` | test |
| Every user-facing string goes through `useTranslations()` (invariant 7) | `AGENTS.md` | prose |
| Every feature ships a public API procedure first (invariant 23) | `AGENTS.md` | prose |
| Never auto-apply `db:migrate` | `AGENTS.md` | prose |
