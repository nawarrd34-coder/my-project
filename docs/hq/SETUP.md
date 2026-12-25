# YouthStudio headquarters: setup

The headquarters lives at `/hq`. The Business Health Check stays where it was, at `/`.

## Try it on your computer

```bash
npm install
npm run dev
```

Open `http://localhost:3000/hq`, create the owner account, then choose **Switch to demo workspace** in the account menu. The demo has generated orders, conversations and videos, and a **Simulate an event** button. Demo and live data share the same tables but never mix: every row carries its workspace, and every query filters on it.

Without `DATABASE_URL`, development keeps its data in `.data/hq`.

## What production needs

| What | Where to get it | Variable |
|---|---|---|
| PostgreSQL database | Supabase, Neon or any other provider. Tables are created on first use, in the `hq` schema. | `DATABASE_URL` |
| Encryption key | `openssl rand -base64 32` | `HQ_ENCRYPTION_KEY` |
| Setup token | Any random text. Asked for once, when the owner account is created. | `HQ_SETUP_TOKEN` |
| Public address | Your domain, with `https://` | `HQ_PUBLIC_URL` |
| Schedule secret | Any random text of 16 characters or more | `CRON_SECRET` |
| Claude API key (optional) | [platform.claude.com](https://platform.claude.com) | `ANTHROPIC_API_KEY` |

`vercel.json` asks Vercel to call `/api/hq/cron` every 15 minutes. On another host, have any scheduler send `GET /api/hq/cron` with the header `Authorization: Bearer <CRON_SECRET>`. The same checks also run while someone has the headquarters open.

## Connect Salla

1. Create an app at [salla.partners](https://salla.partners). Start with a demo store there to test without real customers.
2. Scopes: Orders (read and write), Products (read), offline access.
3. Callback URL: `https://YOUR-DOMAIN/api/hq/oauth/salla/callback`
4. Webhook URL: `https://YOUR-DOMAIN/api/webhooks/salla`, security strategy **Signature**.
5. Events: `order.created`, `order.updated`, `order.status.updated`, `order.cancelled`, `order.refunded`, `product.updated`, `product.quantity.low`.
6. In the headquarters, Settings > Integrations: enter Client ID, Client secret and Webhook secret, save, then **Connect Salla**.

The first sync reads the last 90 days. After that, webhooks bring changes as they happen, and each scheduled run re-reads the last 3 days and older open orders in case a webhook was missed. If your store has custom statuses, check Settings > Rules > How Salla statuses are read.

## Connect WhatsApp

1. In [Meta for Developers](https://developers.facebook.com), create a Business app and add WhatsApp.
2. Create a system user in Meta Business Settings and give it a permanent token with `whatsapp_business_messaging` and `whatsapp_business_management`.
3. Enter Phone number ID, access token, app secret and a verify token of your choice in Settings > Integrations.
4. In the Meta app, WhatsApp > Configuration: callback `https://YOUR-DOMAIN/api/webhooks/whatsapp`, the same verify token, and subscribe to `messages`. If the WhatsApp Business phone app stays in use on that number, also subscribe to `smb_message_echoes`.

Limits set by Meta: conversations from before the connection are not available, and 24 hours after the customer's last message only approved templates may be sent. The inbox blocks free text after that point. Sending templates is not built yet.

## Connect TikTok

1. Create an app at [developers.tiktok.com](https://developers.tiktok.com) with Login Kit.
2. Scopes: `user.info.basic`, `user.info.stats`, `video.list`. TikTok reviews the last two.
3. Redirect URI: `https://YOUR-DOMAIN/api/hq/oauth/tiktok/callback`

TikTok only gives running totals, so the headquarters stores one snapshot a day. "Views gained" and "followers gained" appear after the second day.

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

- **Sales:** orders placed in the period, without cancelled and unpaid ones. **Net revenue:** sales minus returned orders.
- **Response time:** from the first unanswered message to the reply. Several messages in a row count once.
- **Estimated net profit:** net revenue minus recorded expenses. Not shown until the cost of goods is entered for the period.
- **Changes in %:** compared with the same part of the previous period. Left out when our records do not cover that period.

## Tests

`npm test` runs everything against an in-memory PostgreSQL and local stand-ins for the three platforms. To use a real server, set `HQ_TEST_DATABASE_URL`. That database is written to, so use an empty one.
