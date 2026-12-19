import { spawnSync } from "node:child_process"
import { closeSync, openSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { parseArgs } from "node:util"

/**
 * Runs one workspace's test suite and lists its test files, slowest first.
 *
 *     node scripts/profile-test-files.mjs <workspace dir> [--top N]
 *
 * Vitest's `json` reporter times a file from its first test to its last, which
 * leaves out the imports that dominate these suites. This uses a temporary
 * reporter that reads each module's diagnostics instead, and adds up the same
 * phases vitest tracks per file: environment, prepare, setup, import, tests.
 * The time a worker waits for transforms is part of setup and import.
 */

const USAGE =
  "Usage: node scripts/profile-test-files.mjs <workspace dir> [--top N]"
const LOG_TAIL_LINES = 60

const reporterSource = (reportFile) => `
import { writeFileSync } from "node:fs"

export default class {
  onTestRunEnd(testModules) {
    const files = testModules.map((testModule) => {
      const timing = testModule.diagnostic()
      return {
        file: testModule.moduleId,
        failed: testModule.state() === "failed",
        other: timing.environmentSetupDuration + timing.prepareDuration,
        import: timing.setupDuration + timing.collectDuration,
        tests: timing.duration,
      }
    })
    writeFileSync(${JSON.stringify(reportFile)}, JSON.stringify(files))
  }
}
`

const parseCli = () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { top: { type: "string" } },
  })
  const top =
    values.top === undefined ? Number.POSITIVE_INFINITY : Number(values.top)

  if (positionals.length !== 1) {
    throw new Error("expected exactly one workspace directory")
  }

  if (values.top !== undefined && !(Number.isInteger(top) && top > 0)) {
    throw new Error("--top must be a positive integer")
  }

  return { workspace: path.resolve(positionals[0]), top }
}

const resolveVitestBin = (workspace) => {
  const require = createRequire(path.join(workspace, "package.json"))
  const manifestPath = require.resolve("vitest/package.json")

  return path.join(path.dirname(manifestPath), require(manifestPath).bin.vitest)
}

const seconds = (ms) => `${(ms / 1000).toFixed(2)}s`

const fileTime = (entry) => entry.other + entry.import + entry.tests

const printTimings = (workspace, files, top, wallTime) => {
  const sorted = files.toSorted((a, b) => fileTime(b) - fileTime(a))
  const row = (cells, label) =>
    console.log(`${cells.map((cell) => cell.padStart(9)).join("")}  ${label}`)

  row(["total", "import", "tests", "other"], "file")

  for (const entry of sorted.slice(0, top)) {
    row(
      [fileTime(entry), entry.import, entry.tests, entry.other].map(seconds),
      `${path.relative(workspace, entry.file)}${entry.failed ? " (FAILED)" : ""}`,
    )
  }

  const sum = (pick) => files.reduce((total, entry) => total + pick(entry), 0)

  console.log(
    `\nTotal (sum of per-file times, all ${files.length} files): ${seconds(sum(fileTime))}` +
      ` (import ${seconds(sum((entry) => entry.import))},` +
      ` tests ${seconds(sum((entry) => entry.tests))})`,
  )
  console.log(`Suite wall time: ${seconds(wallTime)}`)
}

const profile = async ({ workspace, top }, vitestBin, tempDir) => {
  const reportFile = path.join(tempDir, "report.json")
  const reporterFile = path.join(tempDir, "reporter.mjs")
  const logFile = path.join(tempDir, "vitest.log")
  await writeFile(reporterFile, reporterSource(reportFile))

  const log = openSync(logFile, "w")
  const startedAt = performance.now()
  const result = spawnSync(
    process.execPath,
    [vitestBin, "run", "--reporter=default", `--reporter=${reporterFile}`],
    { cwd: workspace, stdio: ["ignore", log, log] },
  )
  const wallTime = performance.now() - startedAt
  closeSync(log)

  const files = await readFile(reportFile, "utf8").then(JSON.parse, () => [])
  const passed = result.status === 0

  if (!passed || files.length === 0) {
    const output = await readFile(logFile, "utf8")
    console.error(
      output.trimEnd().split("\n").slice(-LOG_TAIL_LINES).join("\n"),
    )
  }

  if (files.length === 0) {
    throw new Error(`vitest produced no timing report for ${workspace}`)
  }

  printTimings(workspace, files, top, wallTime)

  if (!passed) {
    throw new Error(
      `the test run FAILED (vitest ${result.signal ?? `exit code ${result.status}`}); timings above may be incomplete`,
    )
  }
}

const main = async () => {
  let options
  let vitestBin

  try {
    options = parseCli()
    vitestBin = resolveVitestBin(options.workspace)
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`)
    process.exitCode = 1
    return
  }

  const tempDir = await mkdtemp(path.join(tmpdir(), "profile-test-files-"))

  try {
    await profile(options, vitestBin, tempDir)
  } catch (error) {
    console.error(`\n${error.message}`)
    process.exitCode = 1
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

await main()
