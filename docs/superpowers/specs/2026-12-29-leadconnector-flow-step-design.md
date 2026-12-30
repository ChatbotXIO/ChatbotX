# LeadConnector (GoHighLevel) flow step — design

Date: 2026-12-29 · Status: approved

Builds on `2026-12-26-leadconnector-connection-design.md` ("the connection spec").
"HighLevel" means GoHighLevel and never appears in customer-facing text. "CRM" below means
the connected HighLevel sub-account. "Contact" alone means a ChatbotX contact.
Items marked **(my call)** were not decided by the user and can be overruled.

## Intent

Customers want to push data to, and pull data from, their HighLevel account while a flow runs.
The user asked for one LeadConnector action in the Perform Action menu, modelled on uChat's:
choose an action, fill in its fields, test it, then save parts of the response to custom fields.

A failed call must never hold up the contact: it is logged where the customer can see it, and
the flow continues, as with other actions.

## Goals

1. One step, 15 actions, chosen from a dropdown inside the step's editor.
2. The step carries the reseller's custom name wherever customers see it.
3. A test sends the same request the live flow would send, and shows the response.
4. Response values can be saved to custom fields, with a fallback value.
5. Agents can author, publish and test the step through the public API, CLI and MCP.

## Non-goals

- Triggers or webhooks from HighLevel; syncing or importing contacts.
- Dropdowns listing the CRM's pipelines, stages, users or custom fields. Ids are typed or come
  from variables, as in the reference screenshots; Get Pipelines supplies pipeline and stage ids.
- Removing or replacing tags. Clearing a CRM field.
- Notes, tasks, calendars, conversations, followers, lost reasons.
- Changing External API Request's behaviour.

## Anti-goals

- Wiping a CRM contact's existing tags.
- A blank variable turning a narrow search into "return any record", or an upsert into a
  duplicate record.
- A test that deletes or changes CRM data without the person confirming it.
- Tokens or the client secret in responses, logs, errors or client props.
- A test that passes while the live flow sends something different.

## Approaches considered

1. **One step with a shared action list (chosen by the user).** Each action is defined once: its
   fields, required fields and HighLevel call. The form, validation, test and live run all read it.
   Most work up front; best fit for testing, agents and adding actions.
2. **A preset over External API Request.** Least code, but that step makes one call to any
   address. Adding tags needs two calls, the token would have to be confined to HighLevel, and
   missing fields would surface only as HighLevel errors.
3. **One step type per action, as Google Sheets does.** Ruled out by the single dropdown.

## What users see

**Menu.** A top-level entry next to Google Sheets, labelled with the custom name, with the
neutral icon the settings row uses. **(my call)** It appears under the settings row's rule: app
keys are configured, or a connection exists. **(my call)** It is also offered in Voice flows, as
Google Sheets is. Steps already in a flow always render, whatever the menu shows.

**Node viewer.** The custom name, the chosen action, and the Success and Error outputs.

**Node editor.** A card with an Edit button that opens a dialog, like External API Request:

```
┌ Acme CRM ───────────────────────────────┐
│ Action      [ Upsert Contact         ▾] │
│ Email       [ {{email}}            {} ] │
│ Tags        [ vip                  {} ] │
│              Adds to existing tags      │
│ Test with   [ Jane Doe               ▾] │
│ [Test request]           200 · 340 ms   │
│ { contact: { id: "ocQH…", … } }         │
│ JSON path [contact.id]          [Check] │
│ Save to   [CRM contact ID ▾]      [Add] │
│ JSON path │ Custom field │ Fallback │ ✕ │
└─────────────────────────────────────────┘
```

- The dropdown groups actions under Contacts and Opportunities.
- **(my call)** Switching action keeps values of fields both actions share, drops the rest on
  save, and clears the displayed test response. Mappings are kept.
- If the workspace is not connected, or needs reconnecting, the dialog says so and links to the
  settings row. The step can still be edited and saved; Test request is disabled.

## Actions and fields

All calls use API version `v4` and the sub-account token. The existing scopes cover all of them,
so no reconnect is needed. `*` = required in the form.

| Action | HighLevel call | Fields |
|---|---|---|
| Search contacts | `POST /contacts/search` | Query*, Limit |
| Search duplicate contact | `GET /contacts/search/duplicate` | Email, Phone (one is required) |
| Get contact | `GET /contacts/{id}` | Contact id* |
| Create contact | `POST /contacts` | Contact fields |
| Update contact | `PATCH /contacts/{id}` | Contact id*, contact fields |
| Upsert contact | `POST /contacts/upsert` | Contact fields (email or phone is required) |
| Delete contact | `DELETE /contacts/{id}` | Contact id* |
| Search opportunities | `GET /opportunities/search` | Assigned to, Contact id, Status, Pipeline id, Pipeline stage id, Query, Campaign id, Country, Get calendar events (default/yes/no), Limit |
| Get pipelines | `GET /opportunities/pipelines` | none |
| Get opportunity | `GET /opportunities/{id}` | Opportunity id* |
| Create opportunity | `POST /opportunities/` | Pipeline id*, Name*, Status*, Assigned to, Contact id, Pipeline stage id, Monetary value, Custom fields |
| Update opportunity | `PUT /opportunities/{id}` | Opportunity id*, Assigned to, Status, Pipeline id, Pipeline stage id, Monetary value, Name, Custom fields |
| Upsert opportunity | `POST /opportunities/upsert` | Pipeline id*, Contact id*, Assigned to, Status, Pipeline stage id, Monetary value, Name, Custom fields |
| Delete opportunity | `DELETE /opportunities/{id}` | Opportunity id* |
| Update opportunity status | `PUT /opportunities/{id}/status` | Opportunity id*, Status* |

**Contact fields:** first name, last name, name, email, phone, address (`address1`), city, state,
postal code, country, website, tags, custom fields.

**Keys to remove** (all search and get actions): comma-separated key names removed at any depth
from the response before it is shown or mapped.

Differences from the screenshots:

- Update contact is `PATCH`; `PUT` does not exist in v4.
- The custom-field example uses `fieldValue`. **(my call)** `field_value` is accepted and
  converted, so values copied from uChat work; HighLevel would otherwise silently ignore it on
  opportunity create and update.
- `all` is offered as a status only when searching.
- **(my call)** Contact id is required for Upsert opportunity. Without it HighLevel always creates
  a new opportunity.
- **(my call)** Custom fields are added to Upsert opportunity, and Keys to remove to Get contact,
  for consistency.
- **(my call)** Limit defaults to 1, maximum 100.

### Field rules

- Every text field accepts variables. Values are resolved for the contact running the flow.
- **Blank optional fields are not sent**, so they never change the CRM record. This includes a
  variable that resolves to blank.
- **Required id, or upsert key, resolving to blank:** no call is made; the step fails with a clear
  message.
- **(my call) Search terms and filters that were filled in but resolve to blank:** no call is
  made and the result is "nothing found". Leaving the filter out would return someone else's
  record. For Search duplicate contact this applies only when both email and phone are blank.
- **(my call)** A contact query shorter than 3 characters fails with a clear message, because
  HighLevel rejects it.
- Status accepts a listed value or a variable. A resolved value outside the list fails before the
  call.
- Monetary value is sent as a JSON number, 0 or more; anything else fails before the call.
- Custom fields is a JSON array of `{ "id" or "key", "fieldValue" }`. Variables inside it are
  JSON-escaped. Invalid JSON fails before the call.
- **(my call) A custom-field row whose value resolves to blank is dropped**, and the rest are sent.
  HighLevel clears a field that is sent as an empty string. If no row is left, the field is omitted.
- An unknown or empty variable always counts as blank. The placeholder text itself (`{{email}}`) is
  never sent. External API Request's JSON resolver can leave it in, so don't reuse it unchanged.
- Tags is a comma-separated list; blanks are dropped.

### Tags are added, never replaced (decided by the user)

HighLevel's Update and Upsert overwrite the whole tag list. So:

- **Create** sends tags in the request.
- **Update and Upsert** never send `tags`. After they succeed, `POST /contacts/{contactId}/tags`
  adds them. The response shown and mapped is the contact's, with `tags` set to the full list
  the second call returns.
- **(my call)** Update with only tags filled in skips the update call, adds the tags, then reads
  the contact, so the response has the usual shape.
- **(my call)** If the contact is saved but adding tags fails, the step fails and is logged as
  "saved, but tags were not added". Mappings are still written from the saved contact, so its id
  is not lost. This is the one exception to "a failure leaves custom fields alone".
- The field's help text says tags are added to the existing ones.

## Saving the response

- Each mapping row has a JSON path (up to 200 characters), a custom field, and an optional
  fallback value (up to 5,000 characters, variables allowed).
- Path syntax is the one External API Request uses (`contact.id`, `contacts.0.email`).
  **(my call)** A leading `$.` is accepted, since the reference product writes paths that way.
- Clicking a value in the response fills in its path. **Check** shows the value at the typed path,
  or says nothing was found. **Add** appends a mapping row.
- A value that is missing or null saves the fallback; with no fallback the field is unchanged.
  Non-text values are saved as JSON, as today.
- **A search that finds nothing is a success**, so fallbacks are saved and nothing is logged.
- **(my call)** Delete contact returns no body; it is shown and mapped as `{ "success": true }`,
  matching Delete opportunity.
- Mapping targets are the same fields External API Request offers.

## When a call fails

- The failure is written to the workspace's **Error Logs** with the contact, HTTP status and
  HighLevel's message, using the existing provider-error helper and a new provider,
  `leadconnector`.
- The Error Logs page shows and searches the custom name for that provider. Labels are a static
  map today, so the page must resolve this one for the workspace.
- The step returns the Error output. If it is connected, the flow goes there; otherwise it
  continues with the next step. Custom fields keep their values.
- Server logs carry the action, status and failure kind only: never the token, request or body.
- **(my call) Retries.** 429 and 5xx, and timeouts on calls that are safe to repeat, are retried
  at most twice with a short wait. Create contact and Create opportunity are never retried after
  a timeout or 5xx, because that can create duplicates. One step takes at most 30 seconds.
  HighLevel allows 100 requests per 10 seconds per sub-account, so a large broadcast can exceed
  it; those failures are logged and flows continue. The feature page documents this limit.
- **401.** HighLevel uses 401 both for a dead token and a missing permission. The step fails, and
  the connection's existing health check decides whether it becomes "Needs reconnecting". Nothing
  runs that check automatically today, so a 401 in a live flow must start it, as the connection
  spec promises ("we find out on the next call"). **(my call)** At most once every 10 minutes per
  connection, and without holding up the flow. A dead refresh token found while getting a token
  already marks the connection, and stays as is.
- Not connected, or needs reconnecting: the step fails the same way, without a call.

## Test request

- Sends the current, possibly unsaved, form values through the same code the flow uses.
- **(my call)** The person can pick a contact, using the existing contact search, to fill in
  variables. If the form contains variables and no contact is chosen, the test asks for one
  instead of sending `{{…}}`. Members who may not see contacts' email and phone cannot pick one,
  because the response could reveal them; they can still test with typed values.
- Shows status code, duration and response, including HighLevel's error responses. Response
  headers are not shown **(my call)**.
- A test **never** writes to custom fields or Error Logs.
- **(my call)** Actions that change CRM data ask for confirmation first. The two deletes get a
  stronger warning; for contacts it says this can't be undone from here.
- **(my call)** Needs the `flows` permission, checked on the server. External API Request's test
  only checks workspace membership, which is too open for a button that can read and delete CRM
  records. Anyone who can edit flows could do the same by publishing one.

## API

- Flow create, draft update and publish accept the step in the raw node graph, with descriptions
  on every field and messages naming the missing one. **(my call)** It is not added to the short
  flow-spec format that `flows.validate` takes; External API Request and Google Sheets aren't in
  it either.
- One new public operation runs a test: action, field values and optional contact id in; status
  code, duration and response out. **(my call)** It needs the `integrations` scope, and its
  description says that write actions change real data. It has no confirmation step.
- **(my call)** Passing a contact id also needs the `contacts` scope, and follows the public contact
  routes' limits: only contacts the caller can reach, and none for a caller who may not see email
  and phone.
- The builder's Test request and this operation call the same function.
- Finish with the `cli-mcp-docs` skill.

## Code shape

- **`packages/flow-config`:** a new step type `leadConnector`, its schema, default and the action
  list. One schema variant per action, so invalid combinations cannot be saved.
- **Field keys must not collide with ChatbotX references.** Templates and flow import remap keys
  by name: `pipelineId`, `stageId` and similar mean *ChatbotX* pipelines. Store HighLevel ids
  under distinct keys (for example `crmPipelineId`). Mapping rows use `outputFieldId`, which is
  already remapped as a custom field.
- **`integrations/leadconnector`:** every HighLevel call. The existing client discards error
  bodies on purpose, because token errors can repeat secrets. Keep that for OAuth calls; add a
  separate path for these actions that returns the status and body.
- **`packages/business`:** one service that builds, sends and maps. Tokens come only from
  `integrationLeadConnectorService.getFreshAuth`.
- **`apps/worker`:** a thin handler that resolves variables, calls the service and logs failures.
- **`apps/builder`:** editor, viewer, menu entry, test action and public operation. Reuse the JSON
  tree, response panel and contact search; extract shared parts rather than copying them.
- Register the step everywhere a step type is listed; the exhaustive maps and registration tests
  find most places. Keep Node-only code out of modules the builder's router reaches.
- No database change is expected.

**Templates.** The step travels with a copied flow. **(my call)** HighLevel ids typed into it are
kept unchanged, though they belong to the author's CRM; the feature page says to update them.

## Check first, in the sandbox

Do these before building on them, with throwaway records in a sandbox sub-account:

- Response shapes of all 15 actions, including a search and a duplicate search with no match.
- Add Tags immediately after Upsert, for both a new and an existing contact, keeps old tags.
- Whether contact create, update and upsert reject or ignore `field_value`.
- The error body for a 401 caused by a removed app and for a 422.

If any result contradicts a rule above, bring it back to the user.

## Verified behaviour (sandbox, 2026-12-29)

Live calls on a sub-account token with `Version: v4`. All 15 actions were run again through the
finished service code, with one text custom field on contacts and one on opportunities.
The app itself was not running, so the worker handler, the editor, saving to custom fields and
Error Logs were not part of that check.

- All 15 methods and paths in the table work. Contacts answer `{contact}` (search:
  `{contacts, total}`), opportunities `{opportunity}` (search: `{opportunities, meta}`;
  pipelines: `{pipelines}`). Upsert adds `new`. Successful JSON bodies also carry `traceId`.
- Create, upsert, add tags and both opportunity writes that create return 201; upsert returns 201
  when it updates too. Delete contact returns 204 with no body, delete opportunity 200
  `{success: true}`, update status 200 `{success: true}`.
- `locationId` is not needed anywhere. Create contact rejects it in the body (422); create
  opportunity, contact search, duplicate search, opportunity search and pipelines accepted it.
- Update opportunity is `PUT`; `PATCH` returns 404. Update contact works with `PATCH`, and `PUT`
  also returned 200 and changed only the field sent.
- Duplicate search takes `email` and `number`; `phone` is 422 "property phone should not exist",
  even alongside `email`. It answers `{contact: null}` when nothing matches and 400 with no
  parameter. A match adds `matchingField` (`number` for a phone; `contactId` for an email). A new
  contact matched by email and by number at once.
- Contact search takes `{query, pageLimit}`. No match is `{contacts: [], total: 0}`; a 1 or 2
  character query is 400. A new contact took about 7.5 seconds to appear in search, and a new
  opportunity about 2 seconds. Get by id found a new contact and a new opportunity at once, and
  showed new tags straight after Add Tags.
- Opportunity search takes camelCase `pipelineId`, `pipelineStageId`, `contactId`, `assignedTo`,
  `campaignId`, `getCalendarEvents`, `country`, `query`, `status` (including `all`) and `limit`
  (101 is 400). `location_id`, `contact_id`, `pipeline_id`, `pipeline_stage_id` and `assigned_to`
  are 422. `monetaryValue` is a number; `getCalendarEvents=true` adds `calenders` (their spelling).
- **Deleting a contact deletes its opportunities**, a few seconds later: Get opportunity still
  returned 200 about 0.4 seconds after the delete and 404 about 3 seconds after (two samples).
- Add Tags returns the full list in `tags`, plus `tagsAdded`. Run straight after Upsert, for an
  existing contact and a new one, it kept every tag. Update and Upsert without `tags` left them
  alone; with a `tags` list, both replaced the old one. Tags sent to create or Add Tags came back
  lowercased, trimmed and de-duplicated.
- There is no `name` in contact responses. `name` alone on create, update or upsert came back as
  `firstName` (the first word) and `lastName` (the rest).
- Update opportunity accepted `status`, `pipelineId` and `pipelineStageId` and applied the status
  and stage. Upsert applied `status` and `pipelineStageId`, on a new and an existing opportunity.
- Empty strings sent to Update contact for city and website changed nothing. `phone: ""` on
  Upsert is 422.
- Create opportunity with a string `monetaryValue` is 422; with status `all` is 422. A second
  opportunity for one contact and pipeline is 400 `OPPORTUNITY_NO_DUPLICATE`. A second contact
  with the same email is 400, with the existing contact's name and id in `error.details`.
- Contact create, update and upsert reject `field_value` with 422 ("use fieldValue"). An unknown
  custom field `id` or `key`, or neither, is 422. Opportunity create and upsert (new and
  existing) and update returned success for an unknown `id` with either spelling.
- **Custom field values are saved** by `id` or `key` with `fieldValue`, on contact create, update
  and upsert and on opportunity create, update and upsert. A field's own key is
  `<object>.<name>`. Contacts take it with or without the `contact.` prefix. **Opportunities take
  only the bare name: a key with the `opportunity.` prefix returns success and saves nothing.**
- Sent directly to opportunities, `field_value` was ignored by create and update (success, old
  value kept) and saved by upsert.
- Values come back by position: `customFields.0.fieldValue` under `contact`, `contacts.0` or
  `opportunity`, but `opportunities.0.customFields.0.fieldValueString` in opportunity search. An
  opportunity without values has no `customFields`.
- Sent directly, `fieldValue: ""` and `fieldValue: null` cleared the field on contact update and
  upsert and on opportunity update and upsert. A row the service drops as blank left the old value.
- Create contact with only a tag, only a country or nothing is 422: a contact needs an email,
  phone, first name or last name. Create opportunity without a contact id is 201.
- Update contact and Update opportunity with nothing to change return 200 and change nothing.
- Get, update (a field or only tags) and delete of a deleted contact are 404.
- Errors come in two shapes. Contacts: `{error: {code, message, details?}}`, `message` a string.
  For a bad custom field, `message` is only "One or more custom field values are invalid"; the
  useful text is in `error.details.errors[].message`. Opportunities:
  `{statusCode, message, error?, code?, meta?, traceId?}`, `message` a string, or an array for
  some 422s. A bad token is 401 "Invalid JWT" in both shapes. A missing record is 404 in both.
- Responses carry `x-ratelimit-max` (100), `-remaining`, `-interval-milliseconds` (10000),
  `-limit-daily` (200000), `-daily-remaining` and `-daily-reset`. The 401 and unknown-route
  responses had none.
- **Not verified:** the order of `customFields` when a record has several; custom fields of a type
  other than text; the 401 of a removed app or of a missing permission (only an invalid token was
  sent); 429; a positive match for the `assignedTo` and `campaignId` filters (unknown ids only
  returned nothing); `assignedTo` in a write body; moving an opportunity to another pipeline (the
  account has one).

## Done when

- All 15 actions work in the sandbox from both Test request and a live flow.
- Adding `vip` to a contact tagged `customer, newsletter` leaves all three tags.
- Tests cover: each action's request; blank-variable rules, including custom-field rows; who may
  run a test and with which contact; the throttled health check after a 401; tags on create, update and upsert,
  including the partial failure; mapping and fallback; failure logging and continuing with and
  without a connected Error output; retry rules; no secrets in logs or responses; the custom name
  in menu, viewer, editor and Error Logs; template import leaving HighLevel ids alone.
- Lint and type checks pass for touched packages. `docs/leadconnector.md` covers the step, and
  strings exist in every locale.

## Left to the builder

File layout, component structure, exact copy and error codes, the public operation's path, retry
timings within the limits above, and how the custom name reaches the flow editor.
