#!/bin/sh
# Blocks the two commits .agents/rules/git.md forbids: a commit straight onto
# main/master, and a staged .env file (secrets). Bypass deliberately with
# `git commit --no-verify` if you really mean it.
BRANCH=$(git symbolic-ref --short HEAD 2>/dev/null)
if echo "$BRANCH" | grep -qE '^(main|master)$'; then
  echo "❌ Do not commit on '$BRANCH'. Create a branch: git switch -c <type>/<description>"
  exit 1
fi
ENV_FILES=$(git diff --cached --name-only --diff-filter=ACMR | grep -E '(^|/)\.env($|\.)' | grep -vE '\.env\.(example|sample|template)$')
if [ -n "$ENV_FILES" ]; then
  echo "❌ Refusing to commit env files (secrets):"
  echo "$ENV_FILES" | sed 's/^/  /'
  echo "Unstage them: git restore --staged <file>"
  exit 1
fi
