import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"

/**
 * Agent-facing text (AGENTS.md, CLAUDE.md, .agents/, .claude/agents|commands,
 * docs/agents/) must not point at repo paths that no longer exist: a dead path
 * sends an agent hunting and silently teaches it a stale layout. Checks every
 * backticked or linked path that starts with a top-level repo folder.
 */

const AGENT_TEXT =
  /^(AGENTS\.md|CLAUDE\.md|\.agents\/.*\.md|\.claude\/(agents|commands)\/.*\.md|docs\/agents\/.*\.md)$/
const ROOTS = "apps|packages|integrations|docs|scripts|\\.agents|\\.claude"
const PATH_REF = new RegExp(
  `(?:\`|\\]\\(|\\()((?:${ROOTS})/[A-Za-z0-9_@./\\[\\]()*{},<>-]*[A-Za-z0-9_\\]}*>])`,
  "g",
)
// A glob, a placeholder, or a line-anchored file:line is resolved on the bare path.
const NOT_A_LITERAL_PATH = /[*<>{}]|\.\.\./
const LINE_SUFFIX = /:\d+(-\d+)?$/
const TRAILING_PUNCTUATION = /[.)]+$/

const tracked = execFileSync("git", ["ls-files", "-z"], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
}).split("\0")
const files = tracked.filter(
  (file) => AGENT_TEXT.test(file) && existsSync(file),
)

const dead = []
for (const file of files) {
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, index) => {
      for (const [, ref] of line.matchAll(PATH_REF)) {
        const target = ref
          .replace(LINE_SUFFIX, "")
          .replace(TRAILING_PUNCTUATION, "")
        if (
          !(
            NOT_A_LITERAL_PATH.test(target) ||
            existsSync(target) ||
            tracked.some(
              (path) => path.endsWith(`/${target}`) && existsSync(path),
            )
          )
        ) {
          dead.push(`${file}:${index + 1}: ${target}`)
        }
      }
    })
}

// A gitignored path (a local settings file, a generated file) is legitimate to
// name but absent in CI, so it must not count as dead there either.
const listIgnored = (paths) => {
  try {
    return execFileSync("git", ["check-ignore", "--no-index", "--stdin"], {
      encoding: "utf8",
      input: paths.join("\n"),
    })
  } catch (error) {
    // Exit status 1 means "none of them is ignored".
    if (error.status === 1) {
      return ""
    }
    throw error
  }
}
const ignored = new Set(
  dead.length === 0
    ? []
    : listIgnored(dead.map((entry) => entry.split(": ")[1]))
        .split("\n")
        .filter(Boolean),
)
const missing = dead.filter((entry) => !ignored.has(entry.split(": ")[1]))

if (missing.length > 0) {
  console.error(`Agent text points at ${missing.length} missing path(s):`)
  for (const entry of missing) {
    console.error(`  ${entry}`)
  }
  process.exit(1)
}
console.log(`Checked ${files.length} agent text files — every path exists`)
