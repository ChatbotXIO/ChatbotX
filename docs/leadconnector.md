# LeadConnector

A workspace connects one CRM sub-account from **Settings → Integrations →
LeadConnector**, signing in with OAuth2 through a marketplace app. A flow step
then reads and changes that account's contacts and opportunities (see
[Flow step](#flow-step)). There are no webhooks or contact sync.

"HighLevel" below is the vendor. It is named here only so things can be found in
its portal. Never write it in the UI, URLs, API descriptions, CLI or MCP output.
"Sub-account" is what the vendor's API calls a location.

Code: `integrations/leadconnector` (every vendor call),
`packages/connections/src/lead-connector-teardown.ts`,
`packages/business/src/integration-lead-connector`, table
`IntegrationLeadConnector`. Design and verified vendor behaviour:
`docs/superpowers/specs/2026-12-26-leadconnector-connection-design.md`.

## Admin setup

### 1. Create the marketplace app

In the HighLevel developer portal:

- **Target user:** sub-account. Agency users can install it too, which requires
  bulk installation to be allowed.
- **Scopes:** exactly the 7 in `LEADCONNECTOR_SCOPES`
  (`integrations/leadconnector/src/constants.ts`). The app-key card lists them
  with a copy button. A sign-in that does not grant all of them is refused.
- **Redirect URL:** `{origin}/integrations/crm/callback`, with `{origin}` as in
  [the provider-console runbook](tenancy.md#provider-console-registration-runbook).
  Copy it from the app-key card. The path is `crm` on purpose: the portal
  refuses a redirect URL containing the product name.
- **Client key:** create one and keep its client id and client secret. The part
  of the client id before the hyphen is the app id.

The approval page shows the marketplace app's **own name**. Name the app for the
people who will approve it.

### 2. Enter the keys

The LeadConnector card holds the client id and client secret (stored encrypted).

| Who | Where | Effect |
|---|---|---|
| Platform admin | **Admin → Platform credentials** | Default app for every workspace |
| Reseller | **Manage → Platform credentials** | Their own app for their workspaces, with the redirect URL on their own domain |

Without keys the settings row is hidden, unless a connection already exists.

A connection keeps refreshing with the app that issued its tokens. Rotating that
app's secret is safe: save the new secret on the card. Switching the card to
another app does not move existing connections to it.

### 3. Custom name (white-label)

A reseller can rename the integration in **Manage → Branding** (up to 50
characters, blank means "LeadConnector"). The name follows the workspace's
tenant and applies only while that tenant is active. It does not change the
approval page, and the API, CLI and MCP keep the id `leadConnector`.

## Behaviour

### Signing in

- In the builder, connecting, reconnecting and disconnecting need workspace
  super admin. Over the API (`connections.*`, see the CLI and MCP READMEs) they
  need a token with the `integrations` scope. A person still approves in a
  browser. Login-free [connect links](connect-links.md) do not offer it.
- The vendor's page is the only account picker. It returns either a
  sub-account token, used directly, or an agency token that does not say which
  account was chosen. In the second case the installed accounts are listed and
  the one installed during this sign-in is taken: at most 60 seconds before the
  callback, and not before the session started (with 5 seconds of clock
  allowance). An empty result is read once more. Anything other than exactly one
  match is refused. The agency token is then discarded.
- **One account per workspace**, and one account is connected in one workspace at
  a time. The second workspace is refused without being told which one holds it.
  This happens when the two workspaces use **different marketplace apps**: with
  the same app, the account could not have been chosen. The refused sign-in's
  app stays installed on the account, so remove it there if the account cannot
  be chosen next time.
- A reconnect must return the same account. To use another, disconnect first.
- An account that already has the app **cannot be chosen again**. Remove the app
  from it in the CRM first.
- A sign-in that fails after its sub-account token was obtained removes the app
  again, unless a workspace is using that account or a repeated callback of the
  same sign-in is still connecting it. A sign-in refused for missing
  permissions removes it without checking other workspaces.
- The app **stays installed**, and has to be removed by hand, when the account
  cannot be identified (none or several approved), when creating the
  sub-account token fails, when a temporary failure outlasts its retry, or when
  another workspace holds the account.

### Statuses

| Status | Meaning | What to do |
|---|---|---|
| `connected` | Working | |
| `degraded` | The last health check failed for a passing or unknown reason; the tokens are kept | Verify again later |
| `needs_reauth` | The tokens were refused, or the app was removed from the account | Reconnect. If the account cannot be chosen, remove the app from it first |

There is no stored `disconnected` status: disconnecting deletes the connection.
Only the disconnect response carries it.

Access tokens last about a day. They are refreshed when a caller needs one, never
on a schedule; `connections.verify` refreshes an expired one before checking.
Refresh tokens are single use, so everything goes through
`integrationLeadConnectorService.getFreshAuth` or `connections.refresh`. A
connection unused for a year needs reconnecting. A timeout, 429 or 5xx never
marks a connection `needs_reauth`.

### Disconnecting

Disconnect deletes the connection and its tokens, and **removes the app from
that one account**, using that account's own token, so it can be chosen again.
The removal is skipped while another workspace's connection to the account is
`connected`, `degraded` or `paused` (nothing currently pauses this connection).
If the removal fails, the local disconnect still completes and the person is
told to remove the app by hand. The failure is only in the disconnect result
(`lastError` over the API): the row is gone, so it cannot be read later.

## Flow step

One step, `leadConnector`, shown under the integration's name in **Perform
Action** once app keys exist or a connection does. Pick an action, fill its
fields, test it, and save parts of the response to custom fields. Every text
field takes variables. The step has a **Success** and an **Error** output.

Code: the action list and schema in
`packages/flow-config/src/steps/lead-connector.ts`; the CRM requests, retries and
error messages in `integrations/leadconnector/src/crm-actions.ts` and
`crm-client.ts`; blank rules and response mapping in
`packages/business/src/integration-lead-connector`; the live run in
`apps/worker/src/integration/handlers/lead-connector-handler.ts`; the editor in
`apps/builder/src/features/flows/react-flow/steps/lead-connector`; Test request
in `apps/builder/src/features/integration-lead-connector/lib/test-request.ts`.
Design and verified vendor behaviour:
`docs/superpowers/specs/2026-12-29-leadconnector-flow-step-design.md`.

### Actions

\* = required.

| Action | Fields |
|---|---|
| Search contacts | Query* (3 characters or more), Limit |
| Search duplicate contact | Email, Phone (one is required) |
| Get contact | Contact id* |
| Create contact | Contact fields |
| Update contact | Contact id*, contact fields |
| Upsert contact | Contact fields (email or phone is required) |
| Delete contact | Contact id* |
| Search opportunities | Assigned to, Contact id, Status, Pipeline id, Pipeline stage id, Query, Campaign id, Country, Get calendar events, Limit |
| Get pipelines | none |
| Get opportunity | Opportunity id* |
| Create opportunity | Pipeline id*, Name*, Status*, Assigned to, Contact id, Pipeline stage id, Monetary value, Custom fields |
| Update opportunity | Opportunity id*, Assigned to, Status, Pipeline id, Pipeline stage id, Monetary value, Name, Custom fields |
| Upsert opportunity | Pipeline id*, Contact id*, Assigned to, Status, Pipeline stage id, Monetary value, Name, Custom fields |
| Delete opportunity | Opportunity id* |
| Update opportunity status | Opportunity id*, Status* |

- **Contact fields:** first name, last name, name, email, phone, address, city,
  state, postal code, country, website, tags, custom fields.
- **Status:** `open`, `won`, `lost` or `abandoned`; a search also takes `all`.
- **Limit:** 1 to 100, default 1.
- **Monetary value:** a number, 0 or more.
- **Custom fields:** a JSON array of `{ "id" or "key", "fieldValue" }`; see
  [Custom fields](#custom-fields).
- **Keys to remove** (search and get actions): comma-separated key names removed
  at any depth before the response is shown or saved.

Ids are typed or come from variables; there are no pickers. Get pipelines
returns the pipeline and stage ids. Contact and opportunity ids come from the
searches or from a create or upsert response. No action lists users or campaigns:
take a user id from `assignedTo` of an opportunity in a response, and otherwise
look the id up in the CRM.

### Custom fields

Example: `[{"key": "plan", "fieldValue": "{{plan}}"}]`.

- A value is saved by the field's `id` or its `key`. The CRM shows keys as
  `contact.plan` and `opportunity.plan`. Contacts take a key with or without the
  prefix. Opportunities ignore a prefixed key and still answer with a success,
  so the step removes `opportunity.` before sending.
- `field_value` is accepted and sent as `fieldValue`.
- Variables are escaped for JSON, and invalid JSON fails the step before the
  call.
- **`{{my_json}}` as the whole text is refused**, even when its value is a valid
  array. Write the array in the field and put variables inside it.
- A row whose value is blank is not sent, so the old value stays. The step
  cannot clear a CRM field.
- **Reading values back:** `contact.customFields.0.fieldValue`,
  `opportunity.customFields.0.fieldValue`, and in opportunity search results
  `opportunities.0.customFields.0.fieldValueString`. The number is a position in
  that record's list, not a field id, so it can differ from one record to the
  next. An opportunity without values has no `customFields`.

### Tags

Tags are a comma-separated list. **Update and Upsert add them** to the contact's
tags and never replace them: the contact is saved first, then the tags are added
in a second call. Create sends them with the new contact.

**"The contact was saved, but tags were not added"** means the second call
failed, or was never made because the CRM's reply to the save held no contact
id. The step takes the Error output and logs it, but the contact's other
fields are already saved, and response values are still written to custom fields,
so the CRM contact id is not lost.

### Blank values

A variable that is unknown or empty counts as blank; `{{…}}` is never sent.

- A blank **optional field** is left out, so it does not change the CRM record.
- A blank **required id or value**, or both email and phone where one is needed,
  fails the step without a call.
- A **search value or filter** that was filled in but resolves to blank returns
  "nothing found" without a call. Search duplicate contact does this only when
  both email and phone are blank.
- A **custom-field row** whose value is blank is dropped, and the rest are sent.
- **Create contact** with nothing left to send is refused. The CRM itself refuses
  a contact without an email, phone, first name or last name, for example one
  with only a tag or a country. Name alone is enough: the CRM splits it into
  first and last name.
- A variable that resolves to an invalid status, limit, monetary value or
  custom-field JSON fails the step without a call.

**Limit of the search rule:** a value that is only partly blank still searches
with what is left. `{{first_name}} {{last_name}}` for a contact without a last
name searches by the first name alone and can return someone else. Search by
email or phone instead.

### Saving the response

Each row has a JSON path (`contact.id`, `contacts.0.email`, a leading `$.` is
accepted), a custom field and an optional fallback, which may use variables. In
the editor, run a test and click a value to fill in its path. Wildcards and
filters are not supported. A flow with `contacts[*].id` cannot be published, but
`contacts.*.id` can: there `*` is read as a key name, so nothing is found and the
fallback is saved.

- A missing or null value saves the fallback; without one the field is left as it
  is. Values that are not text are saved as JSON.
- **"Nothing found" counts as success**, so fallbacks are saved and nothing is
  logged.
- A failed step leaves custom fields unchanged (except the tags case above).
- A row that cannot be saved is skipped and does not fail the step.
- A contact's full name comes back as `firstName` and `lastName`; there is no
  `name`, also when only Name was sent.

The CRM's **search takes several seconds to see new records** (about 7.5 for a
contact and 2 for an opportunity, single samples). In the same flow, use the id
from the create step's response instead of searching for the record.

**Deleting a contact also deletes its opportunities**, within a few seconds.

### Failures

A failed step writes an entry to **Error Logs** (the contact, HTTP status and the
CRM's message, under the integration's name; the API returns it as
`leadconnector`) and takes the **Error** output. If that output is not connected,
the flow carries on with the next step. A missing or dead connection fails the
same way, without a call.

The CRM's error messages are shown as the CRM sends them, cut at 500 characters,
in Error Logs and in test results. They do not go to server logs. Our own
messages are in English in Error Logs and over the API. A test result also names
them by code in `errorDetails` (`leadConnectorErrorCodes` in
`packages/flow-config/src/steps/lead-connector-error.ts`), which the editor
translates. A code ending in `Write` means the change may have been saved.

- **Retries:** at most two per step, after 1 and then 3 seconds. A rate-limited
  call (429) is always retried. A timeout, a server error or a success whose
  reply was cut off is retried too, except for **Create contact and Create
  opportunity**, which are never repeated after an uncertain outcome, because
  that could create a duplicate. A failed create may therefore still exist in
  the CRM.
- **Time limit:** 10 seconds per request and 30 seconds for all the CRM calls of
  one step.
- **Unclear writes:** a write fails with **"the change may have been saved"** when
  the CRM may have carried it out: after a timeout, a dropped connection, a
  server error (5xx), or a success whose reply was cut off, unreadable or over
  2 MB. The same goes for a write whose retries were rate-limited after such an
  attempt. If the CRM sent a message of its own, ours follows it. The status is
  that of the last attempt, or none if it got no answer. Check the CRM before
  running a create again. The tags message above keeps its own wording.
- **Refusals** (3xx, and 4xx except 429) are final, also when their reply was cut
  off.
- **401:** the CRM uses it for a dead token and for a missing permission. A live
  run starts the connection's health check in the background, at most every 10
  minutes, and the check decides whether the connection needs reconnecting.
- **Rate limit:** the CRM allows **100 requests per 10 seconds per sub-account**.
  Update and Upsert with tags use two requests, so half as many contacts fit.
- **Broadcasts:** the step does not slow a broadcast down to that limit. When a
  broadcast runs the step for more contacts than fit, the requests over the limit are
  retried as above and then fail. **Those contacts' changes are missing from the
  CRM**, or their contact is saved without its tags. Each one is in Error Logs
  and takes the Error output, and nothing sends it again later. Do not rely on
  one large broadcast to bring every contact into the CRM: send smaller ones
  some time apart, and check Error Logs afterwards.

### Test request

Test request sends the values in the editor, saved or not, the way a flow would,
and shows the status, duration and response. It writes no custom field and no
Error Logs entry.

**A test makes real changes** in the CRM. The builder asks for confirmation
before a write or delete; the public operation (`leadConnector.testRequest`)
does not ask. What is sent is what the form held when the confirmation opened.
If the form changes or the dialog is closed before a write or delete finishes,
its response is not shown, but the dialog says whether that test succeeded. This
needs the node editor to stay open: once it is closed, the outcome is not shown
anywhere, so check the CRM.

- **Builder:** needs the `flows` permission. Choosing a test contact also needs
  permission to see contacts' email and phone, and access to that contact.
- **API, CLI, MCP:** needs the `integrations` scope and is refused for a
  read-only token. `contactId` also needs the `contacts` scope.
- **Variables** need a chosen contact. With `flows` (member) or `automation`
  (token), any variable may be used. Without it, only the contact's profile
  variables (name, email, phone, locale, tags and the like) and contact custom
  fields.
- `{{api_key}}` and `{{page_api_key}}` are always refused: the CRM's reply would
  hand the key back. A live flow is not limited this way.
- **It can differ from a live run:** it uses the contact's most recent inbox, and
  sender and post-comment variables are blank. Appointment variables come from
  the contact's latest appointment, while a live flow uses the appointment it
  runs for, if there is one.
- A retry with the same `Idempotency-Key` sends nothing again and answers with
  the outcome only (`responseOmitted: true`): the response body and error message
  are not stored. The code in `errorDetails` is, because it holds no value.

### Templates

The step travels with a copied flow. **CRM ids stay as they were typed**
(pipeline, stage, contact, opportunity, user and campaign ids, and custom field
ids or keys inside Custom fields), so they point at the author's CRM. Replace
them after installing. The custom fields that receive response values are mapped
to the installing workspace like other references.

## Known limits

- When two people of one agency approve accounts within a minute of each other,
  either can be refused as having approved several accounts. In rare cases, when the
  newest install is not listed yet, the other person's account is connected
  instead: check the account name on the settings row.
- The install time comes from the vendor and is compared with our clock, so the
  **server clock must be accurate**. A clock that is ahead refuses sign-ins as
  "no account" (quick ones from 5 seconds, all of them from a minute); one that
  is behind lets older installs count.
- Reconnecting after a reseller switched to a different marketplace app moves the
  connection to the new app and leaves the **old app installed** on the account.
  Disconnect before switching, or remove the old app by hand.
- Disconnecting while a reconnect sign-in is still open ends that sign-in. If it
  is approved anyway, the app stays installed: remove it by hand.
- A sign-in taking more than 10 minutes leaves the app installed. Remove it from
  that account before trying again.
- Deleting a workspace does **not** remove the app. Disconnect first, or remove
  it by hand.
- Trial expiry and tenant suspension leave the connection and its stored tokens
  unchanged, and the app stays installed.
- The database does not stop two workspaces connecting the same account at the
  same moment.
- `packages/database/scripts/rotate-encryption-key.ts` does not re-encrypt
  integration rows, including `IntegrationLeadConnector.auth`. After rotating
  `ENCRYPTION_KEY`, **keep `ENCRYPTION_KEY_PREV` set until a rotation pass for
  this table exists**, and do not rotate a second time before then: only one
  previous key is kept. If the key that encrypted a row is gone, its tokens are
  unreadable, and the workspace has to remove the app from its account by hand,
  disconnect and connect again.
- The sign-in link sends `version_id` equal to the app id. This is verified only
  for a draft app version: **before publishing the app**, compare it with the
  install link shown in the portal (app → Basic info → Install link →
  Whitelabel).

## Deploying

Every environment needs the `add_leadconnector_tables` migration **before** this
code runs.

**Rolling back once a connection exists:** prefer rolling forward. The previous
release does not know the provider `leadConnector`, and its connections API
checks every row it returns against its own provider list. One such row makes
`connections.get` on it, and every `connections.list` page containing it, fail
with a 500.

It does not know the step `leadConnector` either, and **a live flow that holds
one fails silently**:

- **Running:** the step does nothing and counts as a success. The flow takes the
  **Success** output, or the next step if that output is not connected. Nothing
  is sent to the CRM, no custom field is written, and there is no Error Logs
  entry.
- **Opening:** the flow opens, but the canvas shows neither the step nor its
  outputs, and the node editor shows an empty row that can be removed. Saving
  the draft keeps the step.
- **Publishing:** refused until the step is removed, and so is restoring an older
  version that holds it.

If you have to roll back:

1. On the current release, list the flows whose live version or draft may hold
   the step. The search is by text, so check each one:

   ```sql
   SELECT DISTINCT "workspaceId", "flowId" FROM "FlowVersion"
   WHERE ("isDraft" OR "isLatest") AND "nodes"::text LIKE '%leadConnector%';
   ```

   In each flow, remove the step, connect what followed it again, and publish.
   A run pinned to an older version, such as a contact already waiting in it,
   still uses that version and passes the step as a success.

   A flow installed from a template **with editing locked** refuses this change
   (`templateAllowEditViolation`), and so does restoring an older version of it.
   The lock is set at install, so allowing editing in the template later does not
   lift it. Instead, have the template's publisher remove the step from the
   source flow, publish it and save the template, then sync the installation:
   a sync also replaces locked copies. If the publisher cannot do that, uninstall
   the template. That deletes its copies, except those something else still
   depends on.
2. On the current release, disconnect every LeadConnector connection. This
   deletes the rows, and only this release can remove the app from the accounts.
3. Check that none is left, then deploy the previous release. This must return 0:
   `SELECT count(*) FROM "Connection" WHERE "provider" = 'leadConnector'`.

Leave the migration in place: the previous release ignores the added table and
column.
