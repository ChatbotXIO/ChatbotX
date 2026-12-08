---
name: git
description: >-
  Git rules no hook enforces. Read before committing or opening a pull request.
---

# Git

Hooks enforce the commit format (commit-msg), the branch name (post-checkout), and no commit on `main`/`master` or of `.env` files (pre-commit). The Claude Code hook blocks `git add -A`/`.`, force push and destructive resets. Not enforced:

- Never skip hooks (`--no-verify`) and never push to `main`/`master`.
- PR title uses the commit format `<type>(<scope>): <subject>` (lowercase after the colon, no period, ≤ 100 chars) and references the issue (`#414`).
- One feature or fix per PR. Run `pnpm lint` and `pnpm --filter <app> check-types` first.
