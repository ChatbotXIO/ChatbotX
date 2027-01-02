import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"

/**
 * Keeps the Commercial License files and the directory list in the root
 * `LICENSE` in step.
 *
 * The list is read from the indented `- "<directory>"` sub-bullets only.
 *
 * Usage: node scripts/check-license-scope.mjs [--root <dir>]
 */

const COMMERCIAL_TITLE = "The ChatbotX Commercial License"
const EXCEPTION_HEADING = "Community Edition Exception:"
const LICENSE_FILE_NAMES = new Set(["LICENSE", "LICENSE.txt"])
const SUB_BULLET = /^[ \t]+[-*+].*$/gm
const LISTED_DIRECTORY = /^[ \t]+-[ \t]+"([^"]+)"[ \t]*$/
const BLANK_LINE = /\r?\n[ \t]*\r?\n/
const WHITESPACE_RUN = /\s+/g
// Phrases the exception cannot lose and still grant or limit what it is for.
const EXCEPTION_PHRASES = [
  "for your own organization",
  "publish source code forks",
  "does not permit you to sell",
  "license key checks",
]
// `enterprise` directories that are MIT, as the root `LICENSE` states.
const MIT_PREFIX = "packages/database/"

const parseRoot = (argv) => {
  const index = argv.indexOf("--root")

  if (index === -1) {
    return process.cwd()
  }

  const value = argv[index + 1]

  if (!value) {
    throw new Error("--root takes a directory")
  }

  return path.resolve(value)
}

// `--cached` still lists a tracked file that was deleted but not staged.
const listFiles = (root) =>
  execFileSync("git", ["ls-files", "-z", "-co", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file && existsSync(path.join(root, file)))

const findEnterpriseDirectories = (files) => {
  const directories = new Set()

  for (const file of files) {
    const segments = file.split("/").slice(0, -1)

    segments.forEach((segment, index) => {
      if (segment === "enterprise") {
        directories.add(segments.slice(0, index + 1).join("/"))
      }
    })
  }

  return [...directories].sort()
}

const readCommercialFiles = async (root, files) => {
  const candidates = files.filter((file) =>
    LICENSE_FILE_NAMES.has(path.posix.basename(file)),
  )
  const contents = await Promise.all(
    candidates.map(async (file) => ({
      file,
      content: await readFile(path.join(root, file), "utf8"),
    })),
  )

  return contents.filter(({ content }) => content.startsWith(COMMERCIAL_TITLE))
}

const hasException = (content) => {
  const paragraph = (content.split(EXCEPTION_HEADING)[1] ?? "")
    .split(BLANK_LINE)[0]
    .replace(WHITESPACE_RUN, " ")

  return EXCEPTION_PHRASES.every((phrase) => paragraph.includes(phrase))
}

const main = async () => {
  const root = parseRoot(process.argv.slice(2))
  const rootLicense = await readFile(path.join(root, "LICENSE"), "utf8")
  const violations = []
  const listed = []

  for (const bullet of rootLicense.match(SUB_BULLET) ?? []) {
    const directory = bullet.match(LISTED_DIRECTORY)?.[1]

    if (directory) {
      listed.push(directory)
    } else {
      violations.push(
        `LICENSE: sub-bullet is not a quoted directory: ${bullet.trim()}`,
      )
    }
  }

  const files = listFiles(root)
  const commercialFiles = await readCommercialFiles(root, files)

  if (listed.length === 0) {
    violations.push("LICENSE: no commercial directory is listed")
  }

  for (const directory of listed) {
    if (
      !commercialFiles.some(
        ({ file }) => path.posix.dirname(file) === directory,
      )
    ) {
      violations.push(
        `${directory}: listed in LICENSE but has no LICENSE or LICENSE.txt with the Commercial License`,
      )
    }
  }

  for (const { file, content } of commercialFiles) {
    if (!listed.includes(path.posix.dirname(file))) {
      violations.push(
        `${file}: Commercial License in a directory the root LICENSE does not list`,
      )
    }

    if (content !== commercialFiles[0].content) {
      violations.push(`${file}: differs from ${commercialFiles[0].file}`)
    }

    if (!hasException(content)) {
      violations.push(`${file}: missing the Community Edition Exception`)
    }
  }

  for (const directory of findEnterpriseDirectories(files)) {
    const isCovered = listed.some(
      (entry) => directory === entry || directory.startsWith(`${entry}/`),
    )

    if (!(isCovered || directory.startsWith(MIT_PREFIX))) {
      violations.push(
        `${directory}: \`enterprise\` directory not listed in the root LICENSE`,
      )
    }
  }

  if (violations.length > 0) {
    console.error(
      `License scope check failed (${violations.length} problem(s)):`,
    )

    for (const violation of violations) {
      console.error(`  ${violation}`)
    }

    process.exit(1)
  }

  console.log(
    `License scope OK — ${listed.length} commercial directories: ${listed.join(", ")}`,
  )
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
