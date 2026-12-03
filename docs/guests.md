# Trying Ephapse without an account (guests)

Written for: the person who runs this deployment. Once this is done, a visitor whose browser holds
no device note (nobody signed up or signed in with "Remember me" there) lands in the chat instead of
on the sign-in page, sends one message to a free model, and is then asked to sign up free. The
conversation comes with them into the new account.

**The switch, and when.** Guest mode needs Cloudflare Turnstile's two keys (step 2). Without them it
is off whatever else says, and a visitor sees the sign-in page exactly as before 1.36.0. With both
set, guests are on unless `GUEST_MODE=off`, and an administrator's switch (step 5) overrides either
way, at once, on every instance.

**What a guest gets.** This page describes it; `server/guests.js` and `GUEST_LIMITS` in
`server/freeTierPeriod.js` decide it.

- One message, answered by a free model, then "Sign up free". A second message is refused (403
  `guest_signup`). The one turn carrying on by itself, resumed or reconnected is that turn, not a
  second message.
- Free models only, on the deployment's shared model keys: CoArena's too since 1.36.1, and from Google only the
  models on its free tier, so no Gemini Pro. A guest follows the administrators' suggestions in the same order as
  an account, CoArena's included, or picks a free model itself.
- The helpers that run inside the server: calculating, converting units and currencies, dates,
  text, data, charts, cards and reading the built-in skills. No web search, page reading, files or
  uploads, cloud computer, pictures, connectors, MCP, bots, automations, projects, sharing, settings
  or keys; the server refuses each of them too, whatever the page shows.
- At most 40 guest messages a day from one address, and all guests together a fifth of the
  deployment's free capacity a day ([§6](#6-what-to-watch)).
- Only a browser without the device note `eph_known`, which a sign-up or a sign-in with "Remember
  me" writes: one holding it is sent to sign in instead. A sign-in without "Remember me" leaves none,
  so the next visitor at a borrowed computer may still try it as a guest.
- Kept 7 days from the last message, then deleted by the sweep. Or carried into the account the
  guest signs up for or signs in to from the same browser: only what fits under that account's
  limits, the rest deleted, and none of the account's own conversations.

**What it costs.** Turnstile's Free plan has up to 20 widgets, unlimited challenges and 10 hostnames
per widget (Cloudflare's plans page, read 2026-12-02). Guests' turns run on the deployment's shared
model keys, free models only. If the Google project behind `GOOGLE_API_KEY` is on Google's Paid Tier
(a billing account linked to it), a guest's turn on a Gemini model is billed like any other turn on
that key: guests are held to Google's free-tier models, not to a free quota. Since 1.36.1 `COARENA_API_KEY`, if set,
answers guests too, within CoArena's free plan ($1 a day at list prices, 10 requests a minute on this account, 2 at
once), which they share with administrators and paid plans; leave it unset and CoArena never sees a guest's message.

## Owner checklist

1. Create the Turnstile widget for `ephapse.net` and `www.ephapse.net`, on the free plan ([§1](#1-create-the-turnstile-widget-free)).
2. Put its two keys on Vercel, Production only, and redeploy ([§2](#2-set-the-two-keys-on-vercel-production-only)).
3. Choose one main host, set `PUBLIC_URL` to it and redirect the other ([§3](#3-one-main-host-set-public_url-and-redirect-the-other)).
4. Try a guest in a private window ([§4](#4-try-a-guest-in-a-private-window)).
5. Know where the switch is ([§5](#5-the-switch-settings--people--guests)).
6. Watch the day's figures beside it ([§6](#6-what-to-watch)).

## 1. Create the Turnstile widget (free)

1. Open <https://dash.cloudflare.com/>, choose the account that holds `ephapse.net`, and open
   **Turnstile → Add widget**.
2. **Widget name:** anything you will recognise, such as `ephapse-guests`.
3. **Region:** *Rest of World*. Cloudflare's docs say the region cannot be changed once the widget
   is created.
4. **Hostname management:** add `ephapse.net` and `www.ephapse.net`. Cloudflare's docs say a hostname
   covers its subdomains, so `ephapse.net` alone would cover both; listing both does no harm. Add no
   `*.vercel.app` address: preview deployments get no Turnstile keys (step 2), so they make no
   guests.
5. **Widget mode:** *Managed*, the mode Cloudflare recommends. The page draws the widget with
   `appearance: 'interaction-only'`, so a visitor sees it only when it needs them to do something. Cloudflare's docs make *Invisible* mode conditional on the
   privacy policy referencing its Turnstile Privacy Addendum, which Ephapse's has linked since
   privacy-2026-12-02; this guide still asks for Managed, the mode Cloudflare recommends.
6. Leave **Pre-clearance** off. Ephapse does not use it.
7. **Create**, then copy the **Site Key** and the **Secret Key**.

## 2. Set the two keys on Vercel, Production only

| Setting | What it is |
|---|---|
| `TURNSTILE_SITE_KEY` | The Site Key. Public: the page draws the widget with it. |
| `TURNSTILE_SECRET_KEY` | The Secret Key. It never leaves the server and is never logged, nor is a token. |

Vercel → the project → **Settings → Environment Variables**: add both for **Production** only, then redeploy, since a
setting reaches only the deployments made after it. Preview deployments get neither, so guest mode stays off there.

Without both keys, guests are off whatever `GUEST_MODE` or the switch says, and the switch's panel says so: "The check
that visitors are people has no keys on this server, so guests stay off whatever is chosen here. The README names the
two settings it needs."

`GUEST_MODE` needs no value: unset, guests are on wherever both keys are set, and `off` turns them off.

## 3. One main host: set `PUBLIC_URL` and redirect the other

The server accepts a token only if it was solved on the deployment's own host: `PUBLIC_URL`'s host when it is set,
otherwise the host the request came to, never both (`server/turnstile.js` `ownHostnames`). With `PUBLIC_URL` set, a
visitor on the other of `ephapse.net` and `www.ephapse.net` is told "We could not check that you are a person. Reload
the page and try again.", and reloading never helps.

So pick one of the two as the main host, set `PUBLIC_URL` to it (for example `https://www.ephapse.net`), and redirect
the other to it, wherever the domain's redirects are kept. Nothing in the repository checks the redirect.

## 4. Try a guest in a private window

After the redeploy:

1. Open a private window, which holds no `eph_known` cookie, and go to the main host.
2. The chat opens with a thin bar: "You're trying Ephapse without an account: one free message." Under the message box,
   a line says that sending a message agrees to the Terms of Service, the Usage Policy and the privacy notice.
3. Send a short message. The check runs, usually unseen, and a free model answers.
4. The box then offers to sign up. Sign up in that window with an address of your own: the conversation moves into the
   new account.
5. Settings → People → Guests shows one guest message today.

**If the check fails,** the page says "We could not check that you are a person. Reload the page and try again." It
says the same whether the widget failed in the browser or the server refused its token, so tell the two apart first:

- **The server refused it** when the deployment's logs show "a guest was refused by the check that it is a person", and
  "Turned away today … by the check" went up on the panel. The log line gives a reason, never the token: `hostname`
  (solved on another host than the one in step 3), `action` (solved for something other than "guest"), `refused`
  (Cloudflare said no), `timeout` (no answer within 5 seconds), `unreachable` or `unreadable`.
- **The widget failed in the browser** when neither moved: nothing was sent to the server. The page does not show
  Turnstile's error code, but writes it to the browser's console (the developer tools' Console tab) as "The check that
  you are a person failed in the browser:" followed by the code. Its error callback answers the failure itself
  (`public/js/guest.js`, `solveCheck`), and Cloudflare's docs say a callback that does so stops Turnstile's own warning
  in the console, so that line is the one to read. The likely code is
  `110200`, "Domain not authorized" (Cloudflare's client-side error codes): the page's host is not in the widget's
  hostname management, so add it (step 1). If the host is listed and the widget still fails there, suspect the page's
  `Referrer-Policy: no-referrer` (`server/securityHeaders.js` and `vercel.json`): Cloudflare's docs say nothing on how
  the widget reads the page's host under it. Changing the header is the owner's decision, and it holds for every page of
  the app.

## 5. The switch: Settings → People → Guests

**Settings → People → Guests**, in the Administration group, for administrators who hold `users` or `free_tier`. It has
three choices:

- "As the server's settings say (on)", or "(off)": `GUEST_MODE` with the two keys decides;
- **On** and **Off**, which override the server's settings.

A change is heard at once, on every instance, and goes into the administrator's security record. Turned off, an open
guest page goes to the sign-in page at its next request, and a guest's conversations stay until they are swept or
carried over. `GUEST_MODE=off` on Vercel does the same once redeployed, unless the switch is set to On.

## 6. What to watch

The panel's lines, here with made-up figures:

- "Guests are on now: a visitor lands in the chat." (or "Guests are off now: a visitor sees the sign-in page.")
- "One message each, and at most 40 a day from one address."
- "3 guest messages today, of 10 for all guests together (20% of the deployment's 50 free requests a day)."
- "Turned away today: 2 by the check that they are a person, 1 by a limit."
- "Guests kept now: 4, each for 7 days from its last message."

**The all-guests limit** is a fifth of the deployment's free capacity a day: 10 a day while the shared
`OPENROUTER_API_KEY` has never bought credit (a fifth of OpenRouter's 50 free requests), and 200 once it has (a fifth of
1,000). The key's status is read once a day by the daily cron (`/api/cron/refresh-models`), by a local server's own
scheduler, and whenever an administrator opens Free allowances, presses "Check again now" or refreshes the model list
by hand. So after buying credit, or changing the key, guests get the new figure at the next daily refresh, at most a day
later, or at once if an administrator opens Free allowances. Until it has been read, the figure is 50.

`FREE_MODEL_DAILY` is optional now. Set it only to state another figure, such as every provider's free allowance added
up. Too high lets guests take more than their share; too low only turns them away sooner.

**Turned away by the check** in numbers, with no guests getting through, points to step 3 or step 4. **Turned away by a
limit** means an address has used its 40 or all guests have used the day's limit; the days are UTC, so they start again
at 07:00 in Vietnam.

## Good to know

- A guest on a borrowed computer has no way to end its guest session: the cookie lasts 7 days, and the next person at
  that browser sees the conversation until it is swept, unless the guest deletes it (owner, 2026-12-02: kept as is).
- A confirmation link opened in another browser carries nothing over: the guest's conversations stay with the guest
  until they are swept, or until the person signs in from the guest's browser.
- One message counts per guest. A visitor who clears cookies holds no device note and no guest cookie, and can become a
  new guest; Turnstile, the 20-an-hour limit on new guests from one address, the address's 40 a day and the all-guests
  limit are what bound that.

## Not yet tried live

Everything above ran against a stand-in for Cloudflare (`test/guests.test.mjs`, `test/ui-guest.test.mjs`). Still to see
live:

- **The real widget:** drawn with `appearance: 'interaction-only'`, `size: 'flexible'` and the page's language, and its
  error and expiry paths.
- **The page policy with the widget's real sub-resources:** whether `script-src` and `frame-src` for
  `https://challenges.cloudflare.com` are enough.
- **`hostname` and `action` against real tokens,** as Cloudflare's siteverify answers them.
- **`Referrer-Policy: no-referrer`** with the real widget (step 4).
- **The redirect between `ephapse.net` and `www.ephapse.net`** that step 3 asks for.
- **The carry-over in a real browser,** from a guest into a new account and into an existing one.
- **The sweep on the deployment's heartbeat,** deleting a guest 7 days after its last message.
- **The shared OpenRouter key's status read by the daily cron** on the real key (`GET /key`), which moves the
  all-guests limit from 10 to 200.
