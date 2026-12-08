---
name: no-dynamic-import
description: >-
  Why dynamic import() is banned in tsdown-built code. Enforced by scripts/check-invariants.mjs.
---

# No dynamic `import()` in tsdown-built code

`packages/*`, `integrations/*`, `apps/worker`, `apps/cli`, `apps/mcp-server` and `apps/javascript-executor` are bundled by tsdown, and a runtime `import()` there breaks the build or the bundled output. Use a static import. If a heavy module must stay out of a hot path, split it into its own package subpath instead. `apps/builder` is exempt: `import()` and `next/dynamic` are fine there.
