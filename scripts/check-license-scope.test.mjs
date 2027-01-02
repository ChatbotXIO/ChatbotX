import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

const SCRIPT = fileURLToPath(
  new URL("./check-license-scope.mjs", import.meta.url),
)

const COMMERCIAL = `The ChatbotX Commercial License (the "Commercial License")

Community Edition Exception:
Run it for your own organization and publish source code forks. This does not
permit you to sell it or remove the license key checks.
`

const ROOT_LICENSE = `Portions of this software are licensed as follows:

* The following directories are under the Commercial License:
  - "apps/builder/src/enterprise"
  - "packages/business/src/enterprise"
* For clarity, "packages/database" is available under the MIT license.
`

const BUILDER_LICENSE = "apps/builder/src/enterprise/LICENSE"
const BUSINESS_LICENSE = "packages/business/src/enterprise/LICENSE.txt"

// An inherited GIT_DIR or GIT_INDEX_FILE (hooks, `git rebase -x`) beats `cwd`,
// and the fixtures would be staged into the caller's repository.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("GIT_")) {
    delete process.env[key]
  }
}

let root

const write = async (file, content) => {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true })
  await writeFile(path.join(root, file), content)
}

const git = (...args) => execFileSync("git", args, { cwd: root })

const check = () =>
  spawnSync(process.execPath, [SCRIPT, "--root", root], { encoding: "utf8" })

const assertFails = (expected) => {
  const { status, stderr } = check()

  assert.equal(status, 1, stderr)
  assert.ok(stderr.includes(expected), stderr)
}

describe("check-license-scope", () => {
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "license-scope-"))
    git("init", "--quiet")
    await write("LICENSE", ROOT_LICENSE)
    await write(BUILDER_LICENSE, COMMERCIAL)
    await write(BUSINESS_LICENSE, COMMERCIAL)
    await write("packages/database/src/schema/enterprise/tenant.ts", "")
    git("add", ".")
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it("passes when the list and the files agree", () => {
    const { status, stdout, stderr } = check()

    assert.equal(status, 0, stderr)
    assert.ok(
      stdout.includes(
        "2 commercial directories: apps/builder/src/enterprise, packages/business/src/enterprise\n",
      ),
      stdout,
    )
  })

  it("fails when a listed directory has no commercial file", async () => {
    // Tracked and deleted without staging, so git still lists it.
    await rm(path.join(root, BUSINESS_LICENSE))

    assertFails("packages/business/src/enterprise: listed in LICENSE")
  })

  it("fails on a commercial file in an unlisted directory", async () => {
    await write("packages/database/src/schema/enterprise/LICENSE", COMMERCIAL)

    assertFails("schema/enterprise/LICENSE: Commercial License in a")
  })

  it("fails when the copies differ", async () => {
    await write(BUSINESS_LICENSE, `${COMMERCIAL}Extra.\n`)

    assertFails("LICENSE.txt: differs from")
  })

  it("fails when the copies lack the exception", async () => {
    const stripped = COMMERCIAL.replace("Community Edition Exception:", "")
    await write(BUILDER_LICENSE, stripped)
    await write(BUSINESS_LICENSE, stripped)

    assertFails("missing the Community Edition Exception")
  })

  it("fails on a new undeclared enterprise directory", async () => {
    await write("apps/worker/src/enterprise/billing.ts", "")

    assertFails("apps/worker/src/enterprise: `enterprise` directory not")
  })

  it("fails when the exception keeps only its heading", async () => {
    const emptied = `${COMMERCIAL.split("Run it")[0]}\nOther terms.\n`
    await write(BUILDER_LICENSE, emptied)
    await write(BUSINESS_LICENSE, emptied)

    assertFails("missing the Community Edition Exception")
  })

  it("fails when a listed directory holds another license", async () => {
    await write(BUSINESS_LICENSE, "MIT License\n")

    assertFails("packages/business/src/enterprise: listed in LICENSE")
  })

  it("fails on a sub-bullet that is not a quoted directory", async () => {
    await write(
      "LICENSE",
      `${ROOT_LICENSE}  - "packages/foo/src/billing" (since v3)\n`,
    )

    assertFails("sub-bullet is not a quoted directory")
  })

  it("fails on an undeclared enterprise directory in packages", async () => {
    await write("packages/ai/src/enterprise/model.ts", "")

    assertFails("packages/ai/src/enterprise: `enterprise` directory not")
  })

  it("passes on directories that need no entry of their own", async () => {
    await write("apps/builder/src/enterprise/a/enterprise/nested.ts", "")
    await write(".gitignore", "node_modules\n")
    await write("node_modules/dep/enterprise/index.js", "")
    await write("docs/LICENSE", "MIT. Not The ChatbotX Commercial License.\n")

    const { status, stderr } = check()

    assert.equal(status, 0, stderr)
  })

  it("fails when the root LICENSE cannot be read", async () => {
    await rm(path.join(root, "LICENSE"))

    assertFails("ENOENT")
  })

  it("fails when the root LICENSE lists nothing", async () => {
    await write("LICENSE", "MIT\n")

    assertFails("no commercial directory is listed")
  })
})
