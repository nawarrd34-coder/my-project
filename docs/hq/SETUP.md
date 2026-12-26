# YouthStudio headquarters: setup

The headquarters lives at `/hq`. The Business Health Check stays where it was, at `/`.

## Try it on your computer

```bash
npm run hq:local
```

It installs, builds and starts the headquarters for this computer only. It also runs in a private GitHub Codespace, without installing anything: [the local test version](LOCAL-TEST.md). To change the code while it runs, use `npm install` and `npm run dev` instead.

Open `http://localhost:3000/hq`, create the owner account, then choose **Switch to demo workspace** in the account menu. The demo has generated orders, conversations and videos, and a **Simulate an event** button. Demo and live data share the same tables but never mix: every row carries its workspace, and every query filters on it.

Without `DATABASE_URL`, both keep their data in `.data/hq`. Only one of them can have it open at a time.

## Deploy, step by step

Setting this up for the first time? Follow [the next stage](NEXT-STAGE.md): a private test site first, then the real accounts.

1. **Database.** Create a PostgreSQL project, for example on Supabase. Use the *transaction pooler* address (port 6543) as `DATABASE_URL` for the app. Keep the direct or session address (port 5432) for backups. Connections over the internet are always encrypted, and the server has to prove its identity. Supabase uses its own certificate authority: download the certificate under Database > Settings > SSL Configuration and save its text as `DATABASE_CA_CERT`. Only `sslmode` in the address, or `PGSSLMODE`, can weaken this. Tables are created on first use, in the `hq` schema.
2. **Host.** Import this repository in Vercel and add the variables below for Production. Use a separate database for previews, never the production one.
3. **Address.** Attach your domain and set `HQ_PUBLIC_URL` to it. Salla, Meta and TikTok all need this address, so do it before connecting them.
4. **Owner.** Open `/hq`, enter the setup token and create the owner account. Then remove `HQ_SETUP_TOKEN`.
5. **Platforms.** Connect Salla, WhatsApp and TikTok as described below. Use a Salla demo store first.
6. **People.** Settings > People and roles: one account per person, with the narrowest role that works.
7. **Watch it.** Point an uptime monitor at `/api/hq/health` (see "When something goes wrong").

| What | Where to get it | Variable |
|---|---|---|
| PostgreSQL database | Supabase, Neon or any other provider | `DATABASE_URL` |
| Its CA certificate, on Supabase | Database > Settings > SSL Configuration | `DATABASE_CA_CERT` |
| Encryption key | `openssl rand -base64 32` | `HQ_ENCRYPTION_KEY` |
| Setup token | Any random text. Asked for once. | `HQ_SETUP_TOKEN` |
| Public address | Your domain, with `https://` | `HQ_PUBLIC_URL` |
| Schedule secret | Any random text of 16 characters or more | `CRON_SECRET` |
| Claude API key (optional) | [platform.claude.com](https://platform.claude.com) | `ANTHROPIC_API_KEY` |

Keep a copy of `HQ_ENCRYPTION_KEY` outside the host, for example in a password manager. Without it the saved platform access can't be read, and each platform has to be connected again.

`vercel.json` asks Vercel to call `/api/hq/cron` every 15 minutes. On another host, have any scheduler send `GET /api/hq/cron` with the header `Authorization: Bearer <CRON_SECRET>`. The same checks also run about once a minute while someone has the headquarters open.

## Connect Salla

1. Create an app at [salla.partners](https://salla.partners). Start with a demo store there to test without real customers. To move to the real store, press **Disconnect** first, then connect it: see [From a test account to the real one](#from-a-test-account-to-the-real-one).
2. Scopes: Orders (read and write), Products (read), offline access.
3. Callback URL: `https://YOUR-DOMAIN/api/hq/oauth/salla/callback`
4. Webhook URL: `https://YOUR-DOMAIN/api/webhooks/salla`, security strategy **Signature**.
5. Events: every `order.*` event, every `product.*` event, `app.store.authorize` and `app.uninstalled`.
6. In the headquarters, Settings > Integrations: enter Client ID, Client secret and Webhook secret, save, then **Connect Salla**. An app published on the Salla App Store can only use Easy Mode: there the store owner installs the app, and access arrives by the `app.store.authorize` event.

The first runs read the last 180 days, newest first (30 to 1095 days, Settings > Rules). After that, webhooks bring changes as they happen, and each run re-reads the last 3 days and older open orders in case a webhook was missed. A late or partial webhook is never trusted: the order is read again from Salla.

### The digital order workflow

| In Salla | In the headquarters | What happens by itself |
|---|---|---|
| مراجعة طلب (`under_review`) | Under review | A review task opens. It becomes a late order after the time set in the rules |
| قيد التنفيذ (`in_progress`) | In progress | The review task closes and a task for the work opens, for the assigned employee |
| تم التنفيذ (`completed`) | Completed | The work task closes. Completion date, employee, value and duration are kept |
| Cancelled or refunded | Cancelled, Refunded | Open tasks close, and the figures and saved reports are corrected |

Employee, progress, expected date and internal notes live only in the headquarters. Salla has no field for them. **Start work** and **Mark as completed** change the order in Salla: the owner's press is the approval, everyone else's becomes a request. The headquarters then reads the order again and shows the new status only if Salla shows it too.

Shipping statuses are not used. If Salla ever sends one, it counts as completed. Change any of this under Settings > Rules > How Salla statuses are read. Start and completion times come from Salla's status history. Where Salla has none, the order says "Date not stated" and is left out of the average duration.

## From a test account to the real one

The headquarters remembers whose records it holds. When a different Salla store, WhatsApp number or TikTok account is connected, it reads and sends nothing until the owner chooses under Settings > Integrations:

- **Erase the old records**: for a test store, test number or sandbox account. Its records and the tasks made from them are deleted here. Nothing changes on the platform. Reports that were already written stay in the archive.
- **Keep both together**: when it is the same business, for example a number that Meta gave a new ID.

WhatsApp messages that arrive before the choice is made are stored and processed after it. If the same store is connected again, nothing is asked. If another store installs the same Salla app while yours is connected, it is ignored and noted in the audit log.

## Connect WhatsApp

1. In [Meta for Developers](https://developers.facebook.com), create a Business app and add WhatsApp.
2. Create a system user in Meta Business Settings, assign the app and the WhatsApp account to it, and give it a permanent token with `whatsapp_business_messaging` and `whatsapp_business_management`.
3. Enter Phone number ID, WhatsApp Business Account ID, access token, app secret and a verify token of your choice in Settings > Integrations, and save.
4. In the Meta app, WhatsApp > Configuration: callback `https://YOUR-DOMAIN/api/webhooks/whatsapp`, the same verify token, and subscribe to `messages`.
5. Press **Connect and test**. This also subscribes the app to the account's messages.
6. Send a message to the number. It should appear within seconds.

**OPEN WHATSAPP** in the office only opens WhatsApp Web, or the WhatsApp app on a phone. You sign in there. The headquarters never asks for a WhatsApp password and can't see that window. A message counts as unread until someone opens the conversation in the headquarters or replies from either place. Opening a chat on the phone doesn't clear it, because Meta doesn't report that.

**The current number stays in the phone app.** It is connected through a Meta partner, not with the steps above: follow [Keep the current WhatsApp Business number](WHATSAPP-COEXISTENCE.md). The steps above are for a number that lives only in the headquarters, or for Meta's free test number. A number that is already used on WhatsApp would have to be [deleted there first](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers), so never use them for the current one.

More than 24 hours after a customer's last message only approved templates may be sent. The inbox then shows the template form. Templates are written and approved in WhatsApp Manager. Ones that need a picture, a code or a changing link can only be sent from there.

Pictures, voice notes and documents up to 16 MB are copied into the database, because Meta deletes them after seven days. Larger files can be opened during those seven days.

## Connect TikTok

1. Create an app at [developers.tiktok.com](https://developers.tiktok.com) with Login Kit.
2. For your own account, add a **Sandbox** and enter the account as a target user. This works without a review. A production app is reviewed first and needs a public website with a privacy policy and terms.
3. Scopes: `user.info.basic`, `user.info.stats`, `video.list`.
4. Redirect URI: `https://YOUR-DOMAIN/api/hq/oauth/tiktok/callback`

Available: followers, total likes, and views, likes, comments and shares per public video. Not available to this kind of app: the text of comments, messages, views per day, audience details and private videos. TikTok gives running totals only, so the headquarters stores one snapshot a day. "Views gained" and "followers gained" appear after the second day.

## Phones and tablets

On a phone `/hq` opens on the owner's home instead of the building: decisions, today's figures, a question box, important updates, new orders, waiting customers, the team, the daily summary and every office. The tabs at the bottom lead to Approvals, Ask, Alerts and Building. **Building** is the full pixel headquarters: drag with one finger, pinch to zoom, tap a room or a person, or choose an office from the list. Turning the phone puts the room beside its workspace. A tablet held upright shows the room above its workspace.

To open it like an app: on an iPhone, Safari > **Share > Add to Home Screen**; on Android, Chrome > menu > **Add to Home screen**. It needs the https address.

## Notifications

The bell (or **Alerts** on a phone) collects decisions that wait, new orders, unanswered customers, late orders and tasks, low stock, system problems and finished reports. Each person sees only what their role can open, and chooses per kind in **Settings > Notifications**: *Alert me*, *Only in the list* or *Off*, with quiet hours in Riyadh time.

**This device** adds alerts from the phone or computer itself, also while the headquarters is closed. Turn it on once on each device, then press **Send a test alert**.

- On an iPhone or iPad, first add the headquarters to the home screen (**Share > Add to Home Screen**) and open it from there. Other browsers work directly.
- An alert names the kind of event and how many are open, never a customer, because others can read a locked screen.
- It follows the same role, choices and quiet hours. It stops when the person signs out on that device, or their account is switched off.
- It is sent as soon as Salla or WhatsApp delivers something, or a colleague asks for a decision. Everything else is found by the background work, every 15 minutes on a host. Only the live workspace sends alerts, never the demo.
- The message is encrypted for that one device and goes through its browser maker (Google, Apple, Mozilla or Microsoft), which is free and needs no account or key. The server has to be able to reach them.

## The assistant

**Ask** answers from the synchronised records and says when something is not connected, out of date or not part of the person's role. Without an AI key it answers these directly, in English, also when asked in Arabic: what the team did today, what is new, late tasks, late orders, orders that need attention, waiting customers, who is responsible for what, what needs approval, and priorities. Any other question needs `ANTHROPIC_API_KEY`. It can't change anything.

## More than one company

One installation can hold several companies. Each has its own headquarters, name, colour, logo, people, roles, integrations, reports and assistant. There is no public sign-up. On the server:

```bash
npm run hq:company -- "Company name" owner@example.com "Owner name"
```

It asks for the first password. The owner then signs in at `/hq/login` like everyone else, and finds their own webhook addresses in **Settings > Integrations**.

- Every request works as the company of the person signed in, and the database itself refuses the rows of any other company. For that the first start creates a database role, `hq_company`, so the user in `DATABASE_URL` needs permission to create roles (`CREATEROLE`). Without it the start stops with a message that says so.
- Platform keys in the server's environment belong to the first company only. The others enter theirs in Settings.
- `ANTHROPIC_API_KEY` is one key for the whole server, so its cost is shared. The assistant only ever receives the records of the company that asks.
- Not built: sign-up, billing, a separate web address per company, and different roles for one person in two companies.

## Backups

Supabase makes daily backups on paid plans and none on the free plan. Also keep your own copy, away from the host:

```bash
pg_dump "$DATABASE_URL_DIRECT" --schema=hq --format=custom --no-owner --file=hq.dump
```

Restore into an empty database, then point `DATABASE_URL` at it:

```bash
pg_restore --no-owner --dbname="$NEW_DATABASE_URL" hq.dump
```

The file holds customer names, phone numbers and messages. Store it encrypted. Try a restore once before you rely on it.

## When something goes wrong

| What happens | What the system does | What you do |
|---|---|---|
| Our server is down | Salla and Meta send events again for a while. The next run also reads recent orders again. | Nothing, once it is back |
| An event can't be processed | Six attempts, further and further apart, then it is listed in the IT office | **Try again** there |
| A platform refuses access | One task in the IT office, and the offices show how old their data is | Connect again in Settings |
| A WhatsApp reply isn't delivered | The customer goes back to unanswered, with Meta's reason | Answer another way |
| Claude doesn't answer | Reports and drafts are written from the records without it | Settings > AI and branding > **Test the connection** |
| Someone forgot a password | | The owner sets a new one in Settings > People and roles |
| The owner is locked out | | `npm run hq:password -- owner@example.com`, with `DATABASE_URL` set |

`GET /api/hq/health` answers 200 while the database works and the background checks run, otherwise 503. With `Authorization: Bearer <CRON_SECRET>` it lists what is configured and how many events are waiting.

## Roles

| Role | Sees and does |
|---|---|
| Owner | Everything, and the only role that approves, manages accounts and connects platforms |
| Manager | Everything except approving, settings and recording expenses |
| E-commerce | Orders, customers, order change requests, own tasks |
| Customer support | WhatsApp inbox, orders, customers, own tasks |
| Social media | TikTok results, social and creative tasks |
| Finance | Finance, orders without customer details, own tasks |
| Operations | Orders without customer details, all tasks, meetings |
| IT | Systems, own tasks |

The server checks the role on every request. Hiding a button is never the only protection.

## What acts alone, and what never does

The agents read records, open and close tasks, and write reports. A change to a Salla order always starts as a request in **Waiting for You**, and is sent to Salla once, after the owner approves it. Refunds are made in Salla itself. WhatsApp replies are drafts until a person presses Send. Sign-ins, approvals, sent messages, settings and synced changes made by people are in the audit log.

## How each number is counted

- **Sales:** orders placed in the period, without cancelled and unpaid ones. **Net revenue:** sales minus returned orders and partial refunds.
- **Response time:** from the first unanswered message to the reply. Several messages in a row count once.
- **Reports** are written after each platform has been read past the end of the period. If one can't be read for six hours, the report is written and says what is missing.
- **Estimated net profit:** net revenue minus recorded expenses. Not shown until the cost of goods is entered for the period.
- **Changes in %:** compared with the same part of the previous period. Left out when our records do not cover that period.

## Tests

`npm test` runs everything against an in-memory PostgreSQL and local stand-ins for the three platforms. To use a real server, set `HQ_TEST_DATABASE_URL`. That database is written to, so use an empty one.
