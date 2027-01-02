# Conversation Intelligence

AI reads finished Inbox conversations and writes a short analysis: the customer's request, the outcome, an attention priority, the next action, customer issues and the commitments your team made. Reports add these analyses up over a period.

This guide has three parts:

1. [Set up and check the first analysis](#1-set-up-and-check-the-first-analysis)
2. [Review Inbox conversations](#2-review-inbox-conversations)
3. [Read the reports](#3-read-the-reports)

Agents and scripts use the same features through the public API, the CLI (`chatbotx conversation-intelligence …`, `chatbotx conversations …`) and the MCP tools named `conversation_intelligence_*`. See `apps/cli/README.md`.

## 1. Set up and check the first analysis

### Before you start

- Connect at least one AI provider in **Integrations**, or use AI Platform if your plan includes it. Without a provider the settings page shows "Connect an AI provider in Integrations to configure models."
- You need permission to change workspace settings.

### Settings

Open **Settings → Conversation Intelligence → Manage**.

| Field | What it does |
|---|---|
| Analyze conversations | Turns analysis on. Only messages received after you turn it on are analyzed; older history is never backfilled. |
| Idle time before analysis | How long AI waits after the last message before automatically analyzing the conversation: 5, 10, 15, 20, 30 or 45 minutes, or 1 hour. |
| Customer intents | Example intents, separated by commas (for example "change delivery address, check order status, request a return"). Up to 50 examples, 80 characters each. Leave out names, order numbers and other customer details. |
| Models and provider priority | Providers are tried from top to bottom; each analysis has up to three attempts. The same order also applies to call summaries. |
| Reasoning effort | None, Low, Medium or High. Models that require reasoning use their lowest supported level when you select None. |

AI Platform credits or your provider's charges may apply. An unchanged completed result is reused without a new model call.

### How the idle time works

The wait starts again with every new message. Example with a 10-minute idle time:

- The last message arrives at 2:07. The analysis becomes due at 2:17.
- If the customer writes again at 2:12, the wait restarts and the analysis is due at 2:22.

At most the last 100 messages and 48,000 characters of an episode are read.

### Check with a test conversation

1. From a test contact, send: "Can I pick up my order on Saturday?"
2. Answer it from the Inbox, for example: "Yes, the store is open on Saturday from 9:00 to 17:00. Your order will be ready at the counter."
3. Send nothing more and wait for the idle time.
4. Open the conversation, then the **AI Insights** tab in the contact panel.
5. Check that the summary names the request (picking up the order on Saturday) and the answer, and that the outcome is **Resolved**. Open **Cited message** to see the messages the analysis relied on.

### When the analysis is still waiting

| What you see | What it means / what to do |
|---|---|
| Analysis pending — no current result available, with a scheduled time | The idle time has not passed yet. Wait, or choose **Analyze now** to skip the wait. |
| Analyzing… | The analysis is running. |
| Analysis failed after three attempts. | Check the model and provider connection in the settings, then use **Analyze now**. It starts a new set of three attempts, and so does saving changed settings. |
| No selected model is available. | Connect a provider or select another model. The analysis is retried automatically every hour, or use **Analyze now**. |
| AI credits or the workspace quota are unavailable. | Add credits or wait for the next billing period. The analysis is retried automatically every hour, or use **Analyze now**. |
| This workspace reached its daily limit of automatic analyses. | A workspace can save up to 2,000 successful automatic analyses per rolling 24 hours. Retries and provider fallback can make additional model calls and consume credits. The analysis is retried automatically an hour later and no attempt is used. **Analyze now** is not limited. |
| Waiting for new eligible messages | Nothing new to analyze since the feature was turned on. |

## 2. Review Inbox conversations

### Needs Attention

The **Needs Attention** toggle at the top of the conversation list shows conversations whose latest analysis has an attention priority of **Low**, **Medium**, **High** or **Urgent**. Priority **None** is left out. With the chip on, the contact panel opens on AI Insights.

### Filter by Outcome and Attention Priority

In the filter menu, **AI Insights** has two groups, each with a **Clear** button:

- **Outcome:** Resolved, Partially Resolved, Unresolved, Waiting Customer, Waiting Business, Abandoned, Unknown.
- **Attention Priority:** Urgent, High, Medium, Low, None.

Filters use the latest valid analysis of each conversation.

### Read the AI Insights tab

From top to bottom:

- **Customer issues:** current issues first, then resolved issues. Each issue shows its outcome, priority, the next action and, when it is resolved, the **Resolution source**: AI inference, Customer confirmation or Agent confirmation.
- **Cited message:** opens the message an issue or finding relies on. If that message was changed or removed, the result is hidden and shows that the evidence is unavailable.
- **Issue history:** every change, who made it (AI, a member or System) and the reason.
- **Commitments:** promises made in the conversation, with who is responsible and the deadline. Mark one fulfilled with **Verify commitments** (evidence is required), or reopen it with **Reopen commitment**.
- **Analysis details:** summary, customer sentiment, topics, **Findings**, **Root causes** (findings that explain why the conversation did not succeed, such as an unanswered question or a bot loop), **Improvement opportunities** and **Bot and agent evaluations**. Each evaluation criterion is Pass, Fail, Not applicable (the situation did not happen) or Insufficient evidence.

### Look at earlier sessions

Choose **History** to see the conversation's sessions. Pick one to read its analysis; it is marked **Historical analysis**. Choose **Back** to return to the latest analysis.

### New messages after the analysis

When "New messages need analysis." appears, the result shown was made before the latest messages. It is kept until the new analysis is ready.

### Correct, merge, split and move issues

With the issue editing permission, use **Edit issues**:

- **Correct:** change the title, outcome, attention priority or state. Only what you change is fixed by hand; the analysis keeps updating the rest. Setting an issue to Resolved records Agent confirmation as its resolution source. Saving without changing anything confirms the values shown.
- **Reopen:** open a resolved issue again.
- **Merge:** join two issues that are the same problem. Later mentions of either order ID go to the merged issue.
- **Split into a new issue:** move occurrences to a new issue; at least one stays on the original. The new issue takes an order ID that only its occurrences mention; otherwise the original keeps it.
- **Move to another issue:** move occurrences to an existing issue.
- **Review match:** **Accept suggested match** or **Keep current issue** when AI was unsure whether two reports are the same problem.

Every change needs a reason and appears in the issue history. Your manual outcome stays until someone changes it again.

### Reuse the analysis in flows and messages

Four system fields insert the latest analysis wherever variables work (flow messages, AI agent prompts, notes, webhooks):

| Variable | Inserts |
|---|---|
| `{{conversation_summary}}` | The summary |
| `{{conversation_next_action}}` | The next action |
| `{{conversation_outcome}}` | The outcome, in Vietnamese for a Vietnamese workspace and in English otherwise |
| `{{conversation_intents}}` | The customer intents, separated by commas |

They read the conversation the flow runs in; without one, the contact's most recently analyzed conversation. They are blank while Conversation Intelligence is off, before the first analysis, or when a message the analysis cites was deleted or edited. A conversation with newer messages shows its last analysis until the next one finishes.

## 3. Read the reports

Open **Dashboard → Conversation Intelligence**. Choose a range of up to 90 days within the past two years, and optionally filter by channel and inbox.

Reports and individual AI Findings pages are cached for two minutes. Choose a column heading to sort across pages and **Load more** to continue. Export includes all matching rows. Each page and export checks Inbox access and the original messages again. Editing or deleting a source hides its finding. Counts update after a background job reviews the conversation. A backup scan runs every five minutes and may take several cycles to reach the affected analysis.

### Comparison with the previous period

Each card compares the selected period with the previous period of the same length:

- **+12%**: a change in percent.
- **+5 pp**: for rates, the difference in percentage points (from 75% to 80% is +5 pp).
- **New**: the previous period was zero.
- **Current state**: cards such as Open customer issues show the value right now and have no comparison.
- **0** means nothing was counted; **No eligible measurements** means there was nothing to measure, for example no issue with a known outcome.

### Tabs

- **Outcomes:** analyzed conversations, resolution rate, resolved issues, average time to first resolution, outcomes, and analysis coverage. Example: 40 resolved out of 50 issues with a known outcome is a resolution rate of 80%.
- **Customer Issues:** open, urgent and high-priority issues, customers with open issues, new and resolved issues, by priority and by age. A customer with two open issues counts once in Customers with open issues and twice in Open customer issues.
- **Commitments:** new, verified fulfilled, pending and overdue commitments, by responsible party. **Due today** and **Due in the next 7 days** are hidden by default; add them with Customize.
- **Business Insights:** customer sentiment, sentiment over time, common customer problems by intent, and AI-generated findings with their finding code.

The ⓘ icon next to each card name explains how it is counted.

### Customize and export

- **Customize** (needs the Customize reports permission): add, move, hide and recolor cards, then **Save changes**. Saved changes affect everyone in the account. **Restore default layout** and **Restore default colors** take effect when you save. If someone else saved in the meantime, the latest layout is loaded and you can apply your change again.
- **Export CSV** (needs the Export reports permission): from a card's ⋯ menu for that card, or **Export CSV · All cards** for every card.

### Troubleshooting

| Problem | What to do |
|---|---|
| "Choose a valid range of up to 90 days within the past two years." | Shorten the range or move it later. |
| No matching records | Try another date range; analyses count in the period when they complete. |
| Episode analysis coverage shows many pending or failed | Check the model settings and the AI credits; see part 1. |
| "Some source evidence was unavailable when this episode was analyzed." | Messages were removed or changed before the analysis; its counts may be partial. |
