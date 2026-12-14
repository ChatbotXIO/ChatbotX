import { exportSPKI, generateKeyPair, generateSecret, SignJWT } from "jose"
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest"
import { LICENSE_ISSUER } from "../src/enterprise/license/public-keys"
import {
  type LicenseKeyMap,
  verifyLicenseToken,
} from "../src/enterprise/license/service"
import { mockLicenseRepository } from "./helpers/license"

const KID = "test-license-key"
const NOW = new Date("2026-01-01T00:00:00.000Z")
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000)
const DAY_SECONDS = 24 * 60 * 60

let privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"]
let publicKeyPem: string
let keyMap: LicenseKeyMap

const defaultPrivateClaims = () => ({
  customerName: "Acme Corp",
  tier: "enterprise" as const,
  features: ["sso", "customBranding"] as const,
  limits: {
    maxWorkspaces: 7,
    maxSeats: null,
    maxChannels: 12,
  },
  licenseId: "lic_test_123",
})

const signLicense = ({
  kid = KID,
  key = privateKey,
  claims = {},
  iat = NOW_SECONDS - 60,
  exp = NOW_SECONDS + 31 * DAY_SECONDS,
  nbf,
}: {
  kid?: string
  key?: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"]
  claims?: Record<string, unknown>
  iat?: number
  exp?: number
  nbf?: number
} = {}) => {
  let jwt = new SignJWT({
    ...defaultPrivateClaims(),
    ...claims,
  })
    .setProtectedHeader({ alg: "EdDSA", kid, typ: "JWT" })
    .setIssuer(LICENSE_ISSUER)
    .setSubject("customer_123")
    .setIssuedAt(iat)
    .setExpirationTime(exp)

  if (nbf) {
    jwt = jwt.setNotBefore(nbf)
  }

  return jwt.sign(key)
}

const tamperPayload = (token: string): string => {
  const [header, payload, signature] = token.split(".")
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))
  claims.licenseId = "lic_tampered"

  return [
    header,
    Buffer.from(JSON.stringify(claims)).toString("base64url"),
    signature,
  ].join(".")
}

describe("enterprise license verification", () => {
  beforeAll(async () => {
    const keyPair = await generateKeyPair("EdDSA", {
      crv: "Ed25519",
      extractable: true,
    })
    privateKey = keyPair.privateKey
    publicKeyPem = await exportSPKI(keyPair.publicKey)
    keyMap = { [KID]: publicKeyPem }
  })

  afterEach(() => {
    delete process.env.LICENSE_KEY
    delete process.env.NEXT_PUBLIC_EDITION
    vi.doUnmock("@chatbotx.io/database/repositories/instance-setting")
    vi.useRealTimers()
    vi.resetModules()
    vi.doUnmock("@chatbotx.io/database/repositories/license")
    vi.doUnmock("@chatbotx.io/redis")
    vi.doUnmock("../src/enterprise/license/public-keys")
  })

  test("returns valid status for an Ed25519 signed license", async () => {
    const token = await signLicense()

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status).toMatchObject({
      state: "valid",
      licenseId: "lic_test_123",
      customerName: "Acme Corp",
      tier: "enterprise",
      features: ["sso", "customBranding"],
      limits: {
        maxWorkspaces: 7,
        maxSeats: null,
        maxChannels: 12,
      },
      issuedAt: new Date((NOW_SECONDS - 60) * 1000).toISOString(),
      expiresAt: new Date(
        (NOW_SECONDS + 31 * DAY_SECONDS) * 1000,
      ).toISOString(),
      daysRemaining: 31,
      keyId: KID,
      error: null,
    })
  })

  test("surfaces signed claims for an expired license", async () => {
    const token = await signLicense({
      exp: NOW_SECONDS - 16 * DAY_SECONDS,
    })

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status).toMatchObject({
      state: "expired",
      licenseId: "lic_test_123",
      customerName: "Acme Corp",
      keyId: KID,
      daysRemaining: -16,
    })
    expect(status.error).toContain("exp")
  })

  test("resolves to grace state within the 14-day window after expiry", async () => {
    const token = await signLicense({
      exp: NOW_SECONDS - 3 * DAY_SECONDS,
    })

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status).toMatchObject({
      state: "grace",
      daysRemaining: -3,
      features: ["sso", "customBranding"],
      graceEndsAt: new Date(
        (NOW_SECONDS + 11 * DAY_SECONDS) * 1000,
      ).toISOString(),
    })
  })

  test("treats exactly 14 days past expiry as expired (boundary)", async () => {
    const token = await signLicense({
      exp: NOW_SECONDS - 14 * DAY_SECONDS,
    })

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status.state).toBe("expired")
    expect(status.graceEndsAt).toBe(NOW.toISOString())
  })

  test("rejects a tampered payload", async () => {
    const token = tamperPayload(await signLicense())

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status.state).toBe("invalid")
    expect(status.licenseId).toBeNull()
    expect(status.error).toBeTruthy()
  })

  test("rejects a token signed with the wrong key", async () => {
    const otherKeyPair = await generateKeyPair("EdDSA", {
      crv: "Ed25519",
      extractable: true,
    })
    const token = await signLicense({ key: otherKeyPair.privateKey })

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status).toMatchObject({
      state: "invalid",
      licenseId: null,
      keyId: KID,
    })
  })

  test("rejects an unknown key id", async () => {
    const token = await signLicense({ kid: "unknown-key" })

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status).toMatchObject({
      state: "invalid",
      keyId: "unknown-key",
      error: "Unknown license key id: unknown-key",
    })
  })

  test("rejects non-EdDSA algorithms before verification", async () => {
    const secret = await generateSecret("HS256")
    const token = await new SignJWT(defaultPrivateClaims())
      .setProtectedHeader({ alg: "HS256", kid: KID, typ: "JWT" })
      .setIssuer(LICENSE_ISSUER)
      .setSubject("customer_123")
      .setIssuedAt(NOW_SECONDS - 60)
      .setExpirationTime(NOW_SECONDS + DAY_SECONDS)
      .sign(secret)

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status).toMatchObject({
      state: "invalid",
      keyId: KID,
      error: "License token must use EdDSA",
    })
  })

  test("rejects a signed license with invalid payload shape", async () => {
    const token = await signLicense({
      claims: {
        limits: {
          maxWorkspaces: -1,
          maxSeats: null,
          maxChannels: 12,
        },
      },
    })

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status.state).toBe("invalid")
    expect(status.error).toContain("Too small")
  })

  test("rejects a license that is not active yet", async () => {
    const token = await signLicense({
      nbf: NOW_SECONDS + DAY_SECONDS,
    })

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status).toMatchObject({
      state: "invalid",
      keyId: KID,
    })
    expect(status.error).toContain("nbf")
  })

  test("rejects a cloud-tier license when only enterprise is allowed", async () => {
    const token = await signLicense({ claims: { tier: "cloud" } })

    const status = await verifyLicenseToken(token, keyMap, {
      currentDate: NOW,
      allowedTiers: ["enterprise"],
    })

    expect(status).toMatchObject({
      state: "invalid",
      error: 'License tier "cloud" cannot be used with this edition',
    })
  })

  test("rejects an enterprise-tier license when only cloud is allowed", async () => {
    const token = await signLicense({ claims: { tier: "enterprise" } })

    const status = await verifyLicenseToken(token, keyMap, {
      currentDate: NOW,
      allowedTiers: ["cloud"],
    })

    expect(status.state).toBe("invalid")
  })

  test("accepts a license whose tier is in allowedTiers", async () => {
    const token = await signLicense({ claims: { tier: "enterprise" } })

    const status = await verifyLicenseToken(token, keyMap, {
      currentDate: NOW,
      allowedTiers: ["enterprise"],
    })

    expect(status.state).toBe("valid")
  })

  test("keeps default behavior when allowedTiers is omitted", async () => {
    const token = await signLicense({ claims: { tier: "cloud" } })

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status.state).toBe("valid")
  })

  test("marks an expired license as invalid (not expired) on tier mismatch", async () => {
    const token = await signLicense({
      claims: { tier: "cloud" },
      exp: NOW_SECONDS - 2 * DAY_SECONDS,
    })

    const status = await verifyLicenseToken(token, keyMap, {
      currentDate: NOW,
      allowedTiers: ["enterprise"],
    })

    expect(status.state).toBe("invalid")
  })

  test("rejects a signed license with the removed enterprise-plus tier", async () => {
    const token = await signLicense({ claims: { tier: "enterprise-plus" } })

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status.state).toBe("invalid")
  })

  test("resolves LICENSE_KEY and exposes its features and limits", async () => {
    process.env.LICENSE_KEY = await signLicense({
      exp: NOW_SECONDS + 400 * DAY_SECONDS,
    })
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    mockLicenseRepository()
    const { getLicenseStatus } = await import(
      "../src/enterprise/license/service"
    )

    const status = await getLicenseStatus()

    expect(status.state).toBe("valid")
    expect(status.limits?.maxWorkspaces).toBe(7)
    expect(status.limits?.maxSeats).toBeNull()
    expect(status.features).toContain("sso")
    expect(status.features).not.toContain("auditLog")
  })

  test("keeps enterprise entitlements while inside the grace window", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    process.env.LICENSE_KEY = await signLicense({
      exp: NOW_SECONDS - 3 * DAY_SECONDS,
    })
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    mockLicenseRepository()
    const { getLicenseStatus, isLicenseEntitled } = await import(
      "../src/enterprise/license/service"
    )

    const status = await getLicenseStatus()

    expect(status.state).toBe("grace")
    expect(isLicenseEntitled(status.state)).toBe(true)
    expect(status.features).toContain("sso")
    expect(status.limits?.maxWorkspaces).toBe(7)
  })

  test("drops entitlements once the grace window has elapsed", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    process.env.LICENSE_KEY = await signLicense({
      exp: NOW_SECONDS - 16 * DAY_SECONDS,
    })
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    mockLicenseRepository()
    const { getLicenseStatus, isLicenseEntitled } = await import(
      "../src/enterprise/license/service"
    )

    const status = await getLicenseStatus()

    expect(status.state).toBe("expired")
    expect(isLicenseEntitled(status.state)).toBe(false)
  })

  test("prefers a valid stored token over an expired LICENSE_KEY", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const envToken = await signLicense({
      exp: NOW_SECONDS - 2 * DAY_SECONDS,
      iat: NOW_SECONDS - 30,
    })
    const storedToken = await signLicense({
      exp: NOW_SECONDS + 31 * DAY_SECONDS,
      iat: NOW_SECONDS - 60,
    })
    process.env.LICENSE_KEY = envToken
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    mockLicenseRepository(storedToken)
    const { getLicenseStatus } = await import(
      "../src/enterprise/license/service"
    )

    await expect(getLicenseStatus()).resolves.toMatchObject({
      state: "valid",
      expiresAt: new Date(
        (NOW_SECONDS + 31 * DAY_SECONDS) * 1000,
      ).toISOString(),
    })
  })

  test("ignores a stored token for a different license", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const envToken = await signLicense({
      exp: NOW_SECONDS - 2 * DAY_SECONDS,
    })
    const storedToken = await signLicense({
      claims: { licenseId: "lic_other" },
      exp: NOW_SECONDS + 31 * DAY_SECONDS,
    })
    process.env.LICENSE_KEY = envToken
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    mockLicenseRepository(storedToken)
    const { getLicenseStatus } = await import(
      "../src/enterprise/license/service"
    )

    await expect(getLicenseStatus()).resolves.toMatchObject({
      state: "grace",
    })
  })

  test("prefers a grace license over a lapsed one for the same licenseId", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const envToken = await signLicense({
      exp: NOW_SECONDS - 16 * DAY_SECONDS,
      iat: NOW_SECONDS - 60,
    })
    const storedToken = await signLicense({
      exp: NOW_SECONDS - 3 * DAY_SECONDS,
      iat: NOW_SECONDS - 30,
    })
    process.env.LICENSE_KEY = envToken
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    mockLicenseRepository(storedToken)
    const { getLicenseStatus } = await import(
      "../src/enterprise/license/service"
    )

    await expect(getLicenseStatus()).resolves.toMatchObject({
      state: "grace",
    })
  })

  test("reuses a resolved license status within the cache TTL", async () => {
    vi.useFakeTimers({ now: NOW })
    process.env.LICENSE_KEY = await signLicense()
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    const repository = mockLicenseRepository()
    const { getLicenseStatus } = await import(
      "../src/enterprise/license/service"
    )

    await getLicenseStatus()
    await getLicenseStatus()
    vi.advanceTimersByTime(59_999)
    await getLicenseStatus()

    expect(repository.findTokenByLicenseId).toHaveBeenCalledTimes(1)
  })

  test("storeLicenseTokenIfNewer re-checks a fresh read, not the cache (O1)", async () => {
    vi.useFakeTimers({ now: NOW })
    const envToken = await signLicense({ iat: NOW_SECONDS - 300 })
    const older = await signLicense({ iat: NOW_SECONDS - 200 })
    const newer = await signLicense({ iat: NOW_SECONDS - 100 })
    process.env.LICENSE_KEY = envToken
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    const repository = mockLicenseRepository()
    const { getLicenseStatus, storeLicenseTokenIfNewer, verifyLicenseToken } =
      await import("../src/enterprise/license/service")

    // The cache still holds the env status when another writer stores `newer`.
    await getLicenseStatus()
    repository.findTokenByLicenseId.mockResolvedValue(newer)
    const candidate = await verifyLicenseToken(older, keyMap)

    const result = await storeLicenseTokenIfNewer({
      candidate: {
        ...candidate,
        licenseId: candidate.licenseId as string,
        expiresAt: candidate.expiresAt as string,
      },
      token: older,
    })

    expect(result.status).toBe("not_newer")
    expect(repository.upsert).not.toHaveBeenCalled()

    const newest = await signLicense({ iat: NOW_SECONDS - 10 })
    const newestStatus = await verifyLicenseToken(newest, keyMap)
    await expect(
      storeLicenseTokenIfNewer({
        candidate: {
          ...newestStatus,
          licenseId: newestStatus.licenseId as string,
          expiresAt: newestStatus.expiresAt as string,
        },
        token: newest,
      }),
    ).resolves.toEqual({ status: "stored" })
    expect(repository.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ token: newest }),
    )
  })

  test("does not cache a stale in-flight read after invalidation", async () => {
    vi.useFakeTimers({ now: NOW })
    process.env.LICENSE_KEY = await signLicense()
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    const repository = mockLicenseRepository()
    let resolveFirstRead: ((token: string | undefined) => void) | undefined
    let signalFirstRead: (() => void) | undefined
    const firstReadStarted = new Promise<void>((resolve) => {
      signalFirstRead = resolve
    })
    repository.findTokenByLicenseId.mockImplementationOnce(
      () =>
        new Promise<string | undefined>((resolve) => {
          resolveFirstRead = resolve
          signalFirstRead?.()
        }),
    )
    const { getLicenseStatus, invalidateLicenseCache } = await import(
      "../src/enterprise/license/service"
    )

    const firstRead = getLicenseStatus()
    await firstReadStarted
    invalidateLicenseCache()
    if (!resolveFirstRead) {
      throw new Error("The first license read did not start")
    }
    resolveFirstRead(undefined)
    await firstRead
    await getLicenseStatus()

    expect(repository.findTokenByLicenseId).toHaveBeenCalledTimes(2)
  })

  test("reads a null licenseEndsAt claim as a lifetime license", async () => {
    const token = await signLicense({ claims: { licenseEndsAt: null } })

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status).toMatchObject({ state: "valid", licenseEndsAt: null })
  })

  test("falls back to exp when the licenseEndsAt claim is omitted", async () => {
    const exp = NOW_SECONDS + 31 * DAY_SECONDS
    const token = await signLicense({ exp })

    const status = await verifyLicenseToken(token, keyMap, { currentDate: NOW })

    expect(status.licenseEndsAt).toBe(new Date(exp * 1000).toISOString())
  })

  test("keeps the cached status when a later stored-token read fails", async () => {
    vi.useFakeTimers({ now: NOW })
    const envToken = await signLicense({
      exp: NOW_SECONDS - 20 * DAY_SECONDS,
      iat: NOW_SECONDS - 30 * DAY_SECONDS,
    })
    const storedToken = await signLicense({
      exp: NOW_SECONDS + 31 * DAY_SECONDS,
    })
    process.env.LICENSE_KEY = envToken
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    const repository = mockLicenseRepository(storedToken)
    const { getLicenseStatus } = await import(
      "../src/enterprise/license/service"
    )

    await expect(getLicenseStatus()).resolves.toMatchObject({ state: "valid" })

    repository.findTokenByLicenseId.mockRejectedValue(new Error("db down"))
    vi.advanceTimersByTime(60_001)
    await expect(getLicenseStatus()).resolves.toMatchObject({ state: "valid" })
    await expect(getLicenseStatus()).resolves.toMatchObject({ state: "valid" })
    // Not cached: every call retries the read until it succeeds.
    expect(repository.findTokenByLicenseId).toHaveBeenCalledTimes(3)
  })

  test("serves the env status uncached when the first stored-token read fails", async () => {
    vi.useFakeTimers({ now: NOW })
    process.env.LICENSE_KEY = await signLicense({
      exp: NOW_SECONDS - 20 * DAY_SECONDS,
      iat: NOW_SECONDS - 30 * DAY_SECONDS,
    })
    const storedToken = await signLicense({
      exp: NOW_SECONDS + 31 * DAY_SECONDS,
    })
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    const repository = mockLicenseRepository(storedToken)
    repository.findTokenByLicenseId.mockRejectedValueOnce(new Error("db down"))
    const { getLicenseStatus } = await import(
      "../src/enterprise/license/service"
    )

    await expect(getLicenseStatus()).resolves.toMatchObject({
      state: "expired",
    })
    await expect(getLicenseStatus()).resolves.toMatchObject({ state: "valid" })
  })

  test("reports missing when LICENSE_KEY is unset", async () => {
    delete process.env.LICENSE_KEY
    vi.resetModules()
    mockLicenseRepository()
    const { getLicenseStatus } = await import(
      "../src/enterprise/license/service"
    )

    await expect(getLicenseStatus()).resolves.toMatchObject({
      state: "missing",
      error: "LICENSE_KEY is not configured",
    })
  })

  const importWithAnchor = async (
    storedToken: string | undefined,
    anchorLicenseId: string | undefined,
  ) => {
    vi.resetModules()
    vi.doMock("../src/enterprise/license/public-keys", () => ({
      LICENSE_ISSUER,
      LICENSE_PUBLIC_KEYS: keyMap,
    }))
    const repository = mockLicenseRepository(storedToken, anchorLicenseId)
    const service = await import("../src/enterprise/license/service")
    return { ...service, repository }
  }

  test("without LICENSE_KEY resolves the activated license's stored token", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"
    vi.useFakeTimers({ now: NOW })
    const stored = await signLicense()
    const { getLicenseStatus, resolveAnchorToken, repository } =
      await importWithAnchor(stored, "lic_test_123")

    await expect(getLicenseStatus()).resolves.toMatchObject({
      state: "valid",
      licenseId: "lic_test_123",
    })
    await expect(resolveAnchorToken()).resolves.toBe(stored)
    expect(repository.findTokenByLicenseId).toHaveBeenCalledWith("lic_test_123")
  })

  test("LICENSE_KEY wins over the activated anchor", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"
    process.env.LICENSE_KEY = "env-token"
    const { resolveAnchorToken, repository } = await importWithAnchor(
      "stored-token",
      "lic_test_123",
    )

    await expect(resolveAnchorToken()).resolves.toBe("env-token")
    expect(repository.findTokenByLicenseId).not.toHaveBeenCalled()
  })

  test("the cloud edition never uses an activated anchor", async () => {
    process.env.NEXT_PUBLIC_EDITION = "cloud"
    const { getLicenseStatus, resolveAnchorToken } = await importWithAnchor(
      "stored-token",
      "lic_test_123",
    )

    await expect(resolveAnchorToken()).resolves.toBeUndefined()
    await expect(getLicenseStatus()).resolves.toMatchObject({
      state: "missing",
    })
  })

  test("does not cache 'missing' while the anchor cannot be read", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"
    vi.useFakeTimers({ now: NOW })
    const { getLicenseStatus, repository } = await importWithAnchor(
      await signLicense(),
      "lic_test_123",
    )
    repository.findTokenByLicenseId.mockRejectedValueOnce(new Error("db down"))

    await expect(getLicenseStatus()).resolves.toMatchObject({
      state: "missing",
    })
    await expect(getLicenseStatus()).resolves.toMatchObject({ state: "valid" })
  })

  test("an activated deployment with no stored token is invalid and not cached", async () => {
    process.env.NEXT_PUBLIC_EDITION = "enterprise"
    vi.useFakeTimers({ now: NOW })
    const { getLicenseStatus, repository } = await importWithAnchor(
      undefined,
      "lic_test_123",
    )

    await expect(getLicenseStatus()).resolves.toMatchObject({
      state: "invalid",
    })
    repository.findTokenByLicenseId.mockResolvedValue(await signLicense())
    await expect(getLicenseStatus()).resolves.toMatchObject({ state: "valid" })
  })
})
