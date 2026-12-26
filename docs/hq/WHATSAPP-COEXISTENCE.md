# Keep the current WhatsApp Business number

Goal: the number stays in the WhatsApp Business phone app and also works in the headquarters. Meta calls this **coexistence**.

Checked against Meta's documentation on 25 December 2026. Main source: [Onboard WhatsApp Business app users](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users).

## Is it possible for our number?

| Question | Answer |
|---|---|
| Does Meta support it? | Yes, but only through a Meta partner (Solution Partner or Tech Provider) and its sign-up window. |
| Could we use our own Meta app? | Not for our own number. Meta refuses a WhatsApp account that belongs to the same business portfolio as the app (error 3441128). |
| Is Saudi Arabia supported? | Meta's documentation has no country list, only an error for unsupported regions (3441042). Two partners list Saudi Arabia as supported: [Chakra](https://chakrahq.com/product/whatsapp/tools/whatsapp-coexistence-support) and [Whautomate](https://whautomate.com/whatsapp-coexistence). Meta has not confirmed this. |
| Is this exact number accepted? | Only the partner's sign-up window can say. It checks the number and stops with an error if it is not eligible. |

**Nothing has been done to the number.** The headquarters contains no code that registers, deregisters, moves or deletes a number.

## Never do this

- Do not delete the WhatsApp Business account in the phone app.
- Do not add the number under *API Setup > Add phone number* in a Meta app. That route needs the number to be deleted from WhatsApp first.
- Do not accept a partner's offer to "migrate" or "move" the number. Ask for **coexistence** by name.

## Check first, without touching the number

1. The phone uses the green **WhatsApp Business** app, version 2.24.17 or newer, not the personal app.
2. The number has been in normal use for some time. Meta refuses very new or quiet numbers and asks to try again later.
3. You are an administrator with full control of the business portfolio in [Meta Business Settings](https://business.facebook.com/settings), and two-factor sign-in is on.
4. The number is not connected to another WhatsApp service or partner, to the inbox of Meta Business Suite, or to Meta's Business Agent.
5. Automatic lists are turned off in the phone app.
6. If a Facebook Page uses the number, that Page belongs to the same business portfolio.

## What changes in the phone app

| Stays the same | Changes |
|---|---|
| One-to-one chats, groups, calls, catalogue, labels, profile | Broadcast lists become read-only |
| Sending from the app stays free | Disappearing messages, view-once and live location are turned off in one-to-one chats |
| WhatsApp Web can be linked again | Every linked device is signed out once. WhatsApp for Windows and Wear OS are not supported |

Group chats do not appear in the headquarters. Messages sent from the headquarters are billed by Meta's price list, and the partner may add its own fee.

## Risks

| Risk | What to do |
|---|---|
| The phone app is not opened for about 14 days: Meta ends the connection | Open it at least once a week. The headquarters opens an urgent task if the connection ends |
| The app is set up on another phone, or the number is changed | Keep the connected app ticked during setup. It then reconnects by itself |
| Chat history is offered only once, within 24 hours of connecting | Check that messages arrive first, then press **Bring over chats** the same day |
| The partner can read messages, because it provides the connection | Choose the partner like a payment provider: contract, data location, how to leave |
| Free text is allowed for 24 hours after a customer writes, counted only from messages after the connection | The headquarters follows this and offers approved templates afterwards |

**Undo:** in the phone app open *Settings > Account > Business Platform > Disconnect Account*. The number keeps working in the phone app.

## Safest order

1. Back up the chats in the phone app.
2. Choose a partner that answers yes to every question below, in writing.
3. Test the headquarters with Meta's free test number. This does not involve your number.
4. In the headquarters open *Settings > Integrations > WhatsApp*, choose **Also in the phone app**, and copy the secret address.
5. Choose a quiet hour. Go through the partner's sign-up window with the phone in hand. If it shows an error, stop: nothing has changed.
6. Enter the Phone number ID, WhatsApp Business Account ID, access token and verify token in the headquarters. Press **Connect and test**. If the test number was used before, choose **Erase the old records**, so its chats never count.
7. Send one message to the number from another phone. It must appear both on the phone and in the inbox.
8. Press **Bring over chats** within 24 hours. Keep the phone app open until it finishes.

## Questions for the partner

- Do you support WhatsApp Business app coexistence for a Saudi number?
- Do you give us a Cloud API access token, the Phone number ID and the WhatsApp Business Account ID?
- Will you set our own webhook address for this number (`override_callback_uri`), with `messages`, `smb_message_echoes`, `smb_app_state_sync` and `history`?
- Do the messages arrive in Meta's original format?
- Will you leave the contacts and history synchronisation to us? It can be started only once.
- What do you charge, and how do we leave without losing the number?

If a partner only offers its own inbox or its own message format, the headquarters cannot use it.

## The secret address

Meta signs messages with the partner's app secret, which a partner does not share. The headquarters therefore accepts messages for this number at an address that contains a 43-character secret. Treat the address like a password. If it leaks, press **Make a new address** and give the new one to the partner; the old one stops working at once.
