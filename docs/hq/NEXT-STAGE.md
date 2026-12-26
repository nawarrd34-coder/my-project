# Next stage: a private test site, then the real accounts

Checked against the official pages of Salla, Vercel, Supabase, Meta and TikTok on 25 December 2026. Where a platform's documentation doesn't answer something, this plan says **not confirmed**.

## The rules

1. Nothing is merged or deployed without the owner's approval. The owner presses the button.
2. The test site and the production site share nothing: separate Vercel project, database, encryption key, Salla app and Meta app.
3. No real customer data on the test site.
4. The current WhatsApp number is never used for testing. It is connected once, straight to production, as the last step.
5. Keys are typed only into the platform that needs them. Never into a chat, an email, GitHub or a screenshot.

## The order

| Stage | What happens | Real accounts touched |
|---|---|---|
| A | Open accounts. Start Salla's identity check first, because it waits for a review | None |
| B | Private test site: Supabase and Vercel | None |
| C | Salla demo store | None |
| D | Meta's free test number | None |
| E | TikTok sandbox | One account, read only |
| F | Review the results together. Decide whether to go on | None |
| G | Production site | None yet |
| H | Real Salla store | Salla |
| I | Real TikTok account | TikTok, read only |
| J | Current WhatsApp number, by coexistence | WhatsApp |

---

## 1. Salla Partners app and demo store

### Account

1. Register as a **Developer** at [portal.salla.partners](https://portal.salla.partners). This is a separate account from your store.
2. Open **Settings > ID Verification**, fill in your identity details, upload the documents it asks for, fill in the payment account and request verification. Salla answers by email, and a verified label then appears on the settings page.

### Demo store

3. Create a demo store from the Partners dashboard, or later on the app's page under **App Testing**. If it asks for a code, the default is `1111`.
4. Add three **digital** products: two without a limit, and one limited to 2 copies.

### App

5. **My Apps > Create App > Private App**, category **General App**. Name it `YouthStudio HQ Test`. It needs a square icon of at least 250 × 250 pixels, a name in Arabic and English, a description of up to 50 characters (for example `Internal order dashboard for YouthStudio`), a website and a support email. Creating the app is enough: never press **Start Publishing your App**.
6. Set these on the app's page, once the test site has its address:

| Section | Value |
|---|---|
| App Keys | **Custom Mode**. Callback URL: `https://TEST-ADDRESS/api/hq/oauth/salla/callback` |
| App Scope | Orders: read and write. Products: read. Nothing else |
| Webhooks | `https://TEST-ADDRESS/api/webhooks/salla?x-vercel-protection-bypass=SALLA-KEY`, strategy **Signature** |
| Store events | Every order event and every product event |

App events, such as an uninstall, are sent without choosing them. `SALLA-KEY` comes from section 2, step 12.

7. In the headquarters open **Settings > Integrations > Salla**, enter Client ID, Client secret and Webhook secret, save, and press **Connect Salla**. Sign in with the **demo** store.

**Not confirmed, ask Salla support now:** can a private app that isn't published be connected to our own live store in Custom Mode, and does that need a review? Their documentation says a private app may be built for one merchant, and that published apps must use Easy Mode. The headquarters supports both modes.

---

## 2. Supabase and Vercel

### Supabase (test database)

1. Create a project named `youthstudio-hq-test`. Region: **Central EU (Frankfurt)**. The region can't be changed later. The free plan is enough for testing.
2. Let Supabase generate the database password, or use letters and digits only, so it fits in an address. Save it in a password manager.
3. **Database > Settings > SSL Configuration:** turn on **Enforce SSL on incoming connections** and download the certificate there. With it the headquarters checks that it is really talking to your database.
4. **Data API settings:** turn off **Automatically expose new tables**, and never add the schema `hq` to the exposed ones. The headquarters doesn't use the Data API.
5. Press **Connect** and copy the **Transaction pooler** address (port 6543), with the user Supabase shows there (`postgres.` and the project's reference). Put the password in it. This is `DATABASE_URL`. That user may create roles, which the separation between companies needs.

A free project is paused after about a week with little use, and it has no automatic backups. That is acceptable for test data only.

### Vercel (test site)

> **On hold since 26 December 2026.** The Pro trial asked for a payment card. Until the owner decides about hosting, testing goes on in [the local test version](LOCAL-TEST.md), which costs nothing and is private.

Use the **Pro** plan: 20 US dollars a month with one seat. The free plan is for personal or non-commercial use only, by Vercel's terms.

Pressing **Deploy** during the import puts code online at once. So the protection comes first:

6. In the team settings set the default Deployment Protection to **All Deployments** with **Vercel Authentication**. Every new project is then private from its first minute.
7. **Settings > Members:** turn **Automatically add private repository committers as Developers** off, so no paid seat is added by itself.
8. After the branch `hq-test` exists (see "How an update reaches the test site"), choose **New Project**, and give Vercel's GitHub app access to **this repository only**. Name the project `youthstudio-hq-test`. This first deployment contains only the Business Health Check from the default branch, no headquarters and no keys.
9. **Settings > Environments > Production > Branch Tracking:** `hq-test`.
10. **Settings > Build and Deployment > Ignored Build Step:** **Only build production**. Work on other branches then never goes online.
11. **Settings > Functions > Function Regions:** Frankfurt (`fra1`), next to the database.
12. **Settings > Deployment Protection > Protection Bypass for Automation:** create two keys, `Salla` and `Meta`. They let these services through to the site. They don't replace the headquarters' own sign-in and signature checks.
13. **Settings > Environment Variables**, for **Production** only:

| Name | Value | Type |
|---|---|---|
| `DATABASE_URL` | From step 5 | Secret |
| `DATABASE_CA_CERT` | The whole text of the certificate file from step 3, including the BEGIN and END lines | Config |
| `HQ_ENCRYPTION_KEY` | A random value from the password manager, 40 characters or more | Secret |
| `CRON_SECRET` | Another random value, letters and digits | Secret |
| `HQ_SETUP_TOKEN` | Another random value. Used once | Secret |
| `HQ_PUBLIC_URL` | `https://TEST-ADDRESS`, without a slash at the end | Config |

14. The owner approves the first headquarters deployment (next heading).
15. Open `https://TEST-ADDRESS/hq`, enter the setup token and create the owner account. Then delete `HQ_SETUP_TOKEN` in Vercel.

### How an update reaches the test site

The test site follows a branch called `hq-test`. New work arrives as a small pull request into that branch. **When the owner presses Merge on it, that is the approval, and Vercel updates the test site.** Nothing else updates it. This never touches the main pull request.

The owner should be the one who presses Merge, for a technical reason too: if the repository is made private, Vercel only deploys commits by people who belong to the Vercel team.

### The GitHub repository is public

Anyone can read the code today. A search of its history for common key formats found no keys. Make it private in **GitHub > Settings > General > Danger Zone** before production, unless it is public on purpose.

### What was tested for this plan

| Tested on 25 and 26 December 2026 | Result |
|---|---|
| All headquarters tests through an encrypted connection pooler in transaction mode, the kind Supabase offers | Passed |
| The same on 26 December with the separation between companies, as a database user with the rights Supabase gives, and a monitor in between. Supabase's pooler can mix up answers when a second query is sent before the first is answered, so the headquarters now never does that | Passed: 0 early queries in 90,000 |
| First day on an empty database: ten visitors at once, the setup token, one owner only, background work, two people reading at the same moment | Passed |
| A database server with an unknown certificate or another name | Refused |
| Webhook addresses with the protection key added: Meta's check, signed and unsigned messages | Signed ones accepted, unsigned ones refused |
| The real Supabase, Vercel, Salla, Meta and TikTok | **Not yet.** That is what this stage is for |

Three things can only be seen on the real site. They are checked on the first day:

- Do Salla and Meta accept a webhook address with a key in it? If one doesn't, that project switches to **Standard Protection**: its address can then be opened by anyone, and the headquarters' own sign-in protects the data.
- Does Vercel's 15-minute schedule reach a protected site? `https://TEST-ADDRESS/api/hq/health` shows the last background run.
- Does Supabase accept everything our tables need?

---

## 3. The current WhatsApp Business number

The full guide, with risks and the questions for the partner, is [Keep the current WhatsApp Business number](WHATSAPP-COEXISTENCE.md).

**How it works.** The number stays in the WhatsApp Business phone app. A Meta partner adds a second connection to the same number, and the headquarters receives and sends through it. Meta calls this coexistence and allows it only through a Solution Partner or Tech Provider.

**Why it waits for production.** Contacts and old chats are offered once, within 24 hours of connecting. Using that on a test site would waste it.

### Before the day

1. Send the details in "What the owner tells us" (section 4), so the choice of partner fits the number.
2. Choose a partner that confirms in writing: coexistence for our country, a Cloud API token for us, our own webhook address for this number, messages in Meta's original format, and that starting the chat import is left to us.
3. Update the phone app (2.24.17 or newer), back up the chats, and check that you have full control of the business portfolio with two-factor sign-in.
4. The production site has run without errors for at least a week, with the real Salla store connected.

### On the day, at a quiet hour

5. In the production headquarters open **WhatsApp > Also in the phone app** and copy the secret address for the partner. If the production site has Deployment Protection on, the partner's address also needs the key.
6. In the partner's window enter the current number. If it offers to **migrate, move, register or delete** the number, stop and close it.
7. The phone shows a message from the official Facebook Business account. Tap **Connect**, then **Connect to the Business Platform**, confirm sharing the chat history, and paste the code back.
8. Enter the four values from the partner in the headquarters and press **Connect and test**.
9. Send a message from another phone. It must appear on the phone **and** in the headquarters.
10. Press **Bring over chats** the same day. Then link WhatsApp Web again: every linked device is signed out once. WhatsApp for Windows no longer works with this number.

**Stop at any error.** To undo: phone app > **Settings > Account > Business Platform > Disconnect Account**. The number keeps working in the phone app.

**Not confirmed:** Meta publishes no list of supported countries, and only the partner's window can say whether this exact number is accepted.

---

## 4. Credentials and permissions

### Where each one is entered

| Credential | From | Enter it in | Permission it carries |
|---|---|---|---|
| `DATABASE_URL` | Supabase > Connect | Vercel, as Secret | Full access to this database |
| `HQ_ENCRYPTION_KEY`, `CRON_SECRET`, `HQ_SETUP_TOKEN` | Password manager | Vercel, as Secret | Protect saved keys, background work and the first sign-in |
| Salla Client ID, Client secret, Webhook secret | Salla app page | HQ > Settings > Integrations | Orders read and write, products read |
| Meta test token, Phone number ID, WhatsApp Business Account ID, App secret, verify token | Meta app | HQ > Settings > Integrations | `whatsapp_business_messaging`, `whatsapp_business_management` |
| TikTok Client key and secret | TikTok sandbox | HQ > Settings > Integrations | `user.info.basic`, `user.info.stats`, `video.list`: read only |
| Partner's token, two IDs and verify token (stage J) | The chosen partner | **Production** HQ only | Messages of this number |
| `ANTHROPIC_API_KEY` (optional) | [platform.claude.com](https://platform.claude.com) | Vercel, as Secret | Report summaries and drafts. Set a monthly limit there |

Keys entered in the headquarters are encrypted before they are stored and are never shown again. Only the owner role can open that page.

Meta's guide also lists `business_management` for the token. The headquarters doesn't use it, so leave it out.

**If a key is ever exposed,** make a new one on that platform straight away and enter it again. The old one stops working.

### What the owner tells us (no secrets)

- WhatsApp: the country code of the number, how long it has been in use, app version, whether another service or the Meta Business Suite inbox is connected to it, whether broadcast lists or WhatsApp for Windows are used, and whether you administer the business portfolio. Not the number itself.
- Whether customer data may be stored in Frankfurt. Neither Supabase nor Vercel offers a region in Saudi Arabia, so ask your legal adviser before stage G.

---

## 5. Testing each integration

A stage is finished when every line passes. If one fails, we stop, fix it, and run that stage again.

### B. Test site

| Do | Expect |
|---|---|
| Open the address in a private window | Vercel asks to sign in. Nothing of the headquarters is visible |
| Create the owner account | The setup form can't be used a second time |
| Open `/api/hq/health` after 30 minutes | `database` and `background` are true |
| Add a person with the Finance role and sign in as them | No customer names or phone numbers |

### C. Salla demo store

| Do | Expect |
|---|---|
| Connect, then compare | The same number of orders and products as in the demo store |
| Place an order on the demo storefront | It appears in the headquarters within a minute |
| Change its status in Salla | The change appears here too |
| Request a status change in the headquarters | Nothing changes in Salla until the owner approves. Then it changes once |
| Reject another request | Nothing changes in Salla |
| Take one order through مراجعة طلب, قيد التنفيذ and تم التنفيذ | Each step appears in Salla and here, the review and work tasks open and close, and the completion record shows date, employee and duration |
| Set an expected date and let it pass | The order is marked late and its employee is told |
| Refund one order in Salla | Revenue falls by that amount, total sales don't |
| Compare one day's sales by hand | The same total |
| Uninstall the app from the demo store | The headquarters shows Salla as disconnected |
| Leave it connected for 15 days | Still connected: access was renewed by itself |

### D. Meta's free test number

1. In [Meta for Developers](https://developers.facebook.com/apps) create an app with the use case **Connect with customers through WhatsApp**, named `YouthStudio HQ Test`.
2. In **API Setup** press **Create a WhatsApp Business account**. **Do not select an existing account, and do not add your own number.** Under **From**, use the test number Meta offers.
3. Under **To**, add the phone of one person in the team.
4. In Business Settings create a system user. Give it the new app and the new test account only, and a token for **60 days** with the two permissions above.
5. Webhook: `https://TEST-ADDRESS/api/webhooks/whatsapp?x-vercel-protection-bypass=META-KEY`, your verify token, fields `messages` and `account_update`. Meta says some notices are only sent when the app is in **Live** mode.

| Do | Expect |
|---|---|
| Send a message to the test number | It appears in the support centre within seconds |
| Wait past the reply target | One overdue task opens |
| Ask for an AI or template draft | It stays a draft until a person presses Send |
| Send the reply | It arrives, and the task closes |
| Compare the dashboard after ten messages | Received, sent, unread and answered match a count by hand |
| Send a picture | It can be opened in the headquarters |
| Try a free reply 24 hours later | Refused. An approved template is offered |
| Press **Disconnect**, then send a message to the test number | Nothing arrives, and replies are refused until you connect again |

### E. TikTok sandbox

1. At [developers.tiktok.com](https://developers.tiktok.com) create an app, switch it to **Sandbox** and create one. Add **Login Kit** and the three permissions.
2. Under **Target users** add the account. TikTok says it can take up to an hour.
3. Redirect URI: `https://TEST-ADDRESS/api/hq/oauth/tiktok/callback`, without anything added. TikTok refuses addresses with parameters.

| Do | Expect |
|---|---|
| Connect | Followers and total likes match the TikTok app |
| Compare three videos | Views, likes, comments and shares match |
| Look at "gained" figures on the first day | "Not available yet", no invented number |

**Not confirmed:** TikTok's pages don't say whether all three permissions work in a sandbox without a review. If one doesn't, the headquarters shows which one is missing.

### F. Before production

- Every line above has passed, and the results are written down.
- Salla has answered the question in section 1.
- A backup was made and restored once.
- The owner says yes in writing.

### G to J. Production

| Stage | Steps |
|---|---|
| G | A second Supabase project on a paid plan (daily backups, never paused) and a second Vercel project with **new** keys. Nothing is copied from the test site |
| H | A second Salla app for the real store. For the first week nobody approves an order change: compare the figures with Salla each day. Then approve one change on an order the team placed itself |
| I | Connect the real TikTok account, by a sandbox or a reviewed app |
| J | The current WhatsApp number, as in section 3 |

To step back at any stage, press **Disconnect** in the headquarters. It stops reading and sending, and deletes the saved access. Nothing changes in the store or on the phone. WhatsApp messages that arrive while it is disconnected stay on the phone and are not added to the headquarters later.

---

## Next session: check the development toolkit

Start the session in the environment **youth**. Its setup script installs the toolkit, and that first start is the proof that it works. Then make one real call with each tool and note the result:

| Tool | Proof |
|---|---|
| Superpowers | Its skills are listed |
| Context7 | One documentation answer through its own tools, not by a direct request |
| Frontend Design, Impeccable, Code Review | Each skill loads |
| Security Guidance | It reviews the next commit |
| Playwright, Chrome DevTools | Each opens the sign-in page |
| GitHub | It reads the open pull request. It is installed read only |

A tool that fails is reported as failed.
