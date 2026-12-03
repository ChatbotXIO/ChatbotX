import { validationException } from "../errors"
import {
  AUTH_TYPE_BY_META,
  assertCredentials,
  type CertificateInput,
  type ConnectorCredentialsInput,
  type ConnectorDetail,
  loadMutableConnector,
  toDetail,
  upsertCredentials,
  withConnectorsLock,
} from "./connectors"
import { callMetaRedacted, type MetaBusinessAgentRequest } from "./runtime"

const PEM_CERTIFICATE_PREFIX = "-----BEGIN CERTIFICATE-----"
const PEM_KEY_PREFIXES = [
  "-----BEGIN PRIVATE KEY-----",
  "-----BEGIN RSA PRIVATE KEY-----",
  "-----BEGIN EC PRIVATE KEY-----",
] as const
/**
 * Replaces the whole credential set (fields left out are removed). A separate
 * action so editing a connection never touches its credentials. The credential
 * kind must be the one the connection was created with.
 */
const setConnectorCredentials = async (
  request: MetaBusinessAgentRequest,
  connectorId: string,
  credentials: ConnectorCredentialsInput,
): Promise<ConnectorDetail> => {
  await assertCredentials(credentials)
  return await withConnectorsLock(request, async (target) => {
    const current = await loadMutableConnector(request, target, connectorId)
    if (AUTH_TYPE_BY_META[current.auth_type] !== credentials.type) {
      throw validationException(
        "auth",
        "These credentials do not match this connection's sign-in type",
      )
    }
    const updated = await callMetaRedacted("write", () =>
      upsertCredentials(request, target, connectorId, credentials),
    )
    return toDetail(updated, null, {
      oauthSentByUs: credentials.type === "oauthClientCredentials",
    })
  })
}

/** The PEM as checked and sent: pasted text often carries blank lines around it. */
const toPem = (
  field: string,
  value: string,
  prefixes: readonly string[],
): string => {
  const pem = value.trim()
  if (!prefixes.some((prefix) => pem.startsWith(prefix))) {
    throw validationException(
      field,
      "This is not a PEM file in the expected format",
    )
  }
  return pem
}

const setConnectorCertificate = async (
  request: MetaBusinessAgentRequest,
  connectorId: string,
  input: CertificateInput,
): Promise<ConnectorDetail> => {
  const clientCertificate = toPem(
    "clientCertificate",
    input.clientCertificate,
    [PEM_CERTIFICATE_PREFIX],
  )
  const clientKey = toPem("clientKey", input.clientKey, PEM_KEY_PREFIXES)
  const caCertificate = input.caCertificate
    ? toPem("caCertificate", input.caCertificate, [PEM_CERTIFICATE_PREFIX])
    : null
  return await withConnectorsLock(request, async (target) => {
    await loadMutableConnector(request, target, connectorId)
    const updated = await callMetaRedacted("write", () =>
      request.gateway.upsertConnectorCertificate(target, connectorId, {
        client_certificate: clientCertificate,
        client_key: clientKey,
        ...(caCertificate ? { ca_certificate: caCertificate } : {}),
      }),
    )
    return toDetail(updated, null)
  })
}

/** Credentials and certificates: write-only secrets, never read back. */
export const metaBusinessAgentConnectorCredentialOperations = {
  setConnectorCredentials,
  setConnectorCertificate,
}
