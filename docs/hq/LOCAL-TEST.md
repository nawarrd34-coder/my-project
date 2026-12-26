# The local test version

The whole headquarters, without hosting, without a payment card and without anything public. There are two ways. Both run the same command and the same code.

| | In a GitHub Codespace | On your own computer |
|---|---|---|
| Install first | Nothing | [Node.js](https://nodejs.org), the LTS version |
| Who can open it | Only you, signed in to your GitHub account | Only that computer |
| Works on your phone | Yes, encrypted | Only on the same Wi-Fi, and not encrypted |
| Cost | Free within GitHub's monthly quota | Free |
| The records | In the codespace | In the folder `.data` |

## In a GitHub Codespace

1. Open [a new codespace on the working branch](https://codespaces.new/nawarrd34-coder/my-project/tree/claude/eager-ritchie-riuc5t), signed in as the owner of the repository. Choose the **2-core** machine and press **Create codespace**.
2. Wait until the terminal shows **YouthStudio headquarters: local test version**. The first time takes several minutes.
3. Open the address under **Open**. Create the owner account straight away, with a password you use nowhere else.
4. In the account menu choose **Switch to demo workspace**.
5. On your phone, open the same address and sign in to GitHub when it asks.

**Keep it private.** The address starts private, which is GitHub's default. In the **Ports** tab, never change its visibility to **Public**.

**Cost.** A personal account includes 120 core hours a month, which is 60 hours on the 2-core machine, and needs no payment details. Without a payment method GitHub blocks further use at the limit instead of charging. If a card is already on your GitHub account, first set a Codespaces budget of 0 dollars that stops usage, under **Settings > Billing**.

**Sleeping.** It stops after 30 minutes without use. Start it again at [github.com/codespaces](https://github.com/codespaces); if the terminal is empty, type `npm run hq:local`. A stopped codespace is deleted after 30 days without use, together with its test records, unless you choose **Keep codespace**.

## On your own computer

**On Windows, the short way:** double-click `start-hq.cmd`, from the project folder or from the folder that holds the downloaded ZIP file. It extracts the project to a folder `youthstudio` in your own user folder, asks before it installs Node.js, starts the headquarters and opens it in the browser. Windows may warn about it, because the file has no paid publisher's certificate. It was checked in a Windows emulator, not yet on a real Windows computer.

**Step by step, on Windows or a Mac:**

1. Install the **LTS** version of [Node.js](https://nodejs.org), with the choices it proposes.
2. Download [the project as a ZIP file](https://github.com/nawarrd34-coder/my-project/archive/refs/heads/claude/eager-ritchie-riuc5t.zip) and unpack it: on Windows right-click it, choose **Extract All** and pick a folder inside your own user folder, such as `C:\Users\your name\youthstudio`, not one directly under `C:\`, which other accounts on the computer could change; on a Mac double-click it.
3. Open the unpacked folder, the one that contains `package.json`, in a terminal:
   - **Windows:** click the address bar of the folder window, type `cmd` and press Enter. Use this Command Prompt, because PowerShell can refuse to run `npm`.
   - **Mac:** open **Terminal**, type `cd` and a space, drag the folder into the window and press Enter.
4. Run:

```bash
npm run hq:local
```

It installs what is missing, builds, and shows the address: `http://localhost:3000/hq`. Close it with Ctrl + C. The records stay for next time. To move to a newer download, close it and copy the folder `.data` from the old folder into the new one.

To try it on a phone on the same Wi-Fi:

```bash
npm run hq:local -- --phone
```

It shows the address for the phone and a setup token, which is asked for once. This connection is not encrypted, so use it at home and with demo data only.

## What can be tested here

| | |
|---|---|
| Every office, the phone and tablet layouts, tasks, approvals, reports, notifications, the assistant's direct answers, roles | Yes, with the demo workspace |
| Alerts on a closed phone | From a codespace, while it is running. **Send a test alert** works at once; real alerts come from the live workspace only, not the demo |
| A Salla demo store: connecting it and reading its orders | Possible from a codespace: the approval returns through your own browser. Not tried yet with the real Salla |
| Messages that Salla, Meta or a partner send by themselves (webhooks) | **No.** They can't pass GitHub's sign-in. The headquarters reads Salla again every few minutes instead. WhatsApp messages need the hosted test site |

Use demo or test data only. Never connect the current WhatsApp number or the real store here.

**To use the Supabase test database instead of the folder,** save `DATABASE_URL`, `DATABASE_CA_CERT` and `HQ_ENCRYPTION_KEY` as Codespaces secrets in your GitHub settings, for this repository only, and rebuild the codespace. Never put them in a file in the repository.

## Hosting without a card, compared on 26 December 2026

| Option | Result |
|---|---|
| Vercel Pro trial | Asked for a card, although its documentation says none is needed. Not used |
| Vercel's free plan | For personal, non-commercial use only. Not suitable for a company |
| GitHub Codespaces | **Chosen for now.** Private by default, no payment details. It sleeps, and can't receive webhooks |
| Netlify's free plan | Allows commercial projects. Its documentation says a private project is visible to the team owner only, which also keeps webhooks out. Whether it asks for a card today is not confirmed |
| Render's free service | Sleeps after 15 minutes. We found no confirmation about a card or a sign-in in front of it |
| Cloudflare's free plan | 10 milliseconds of computing for each request, too little for this application |

A site that receives webhooks has to be reachable by Salla and Meta. That step waits for the owner's decision about hosting.
