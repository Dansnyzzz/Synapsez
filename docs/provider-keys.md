# The deployment's provider keys: Runcrate and CoArena

Written for: the person who runs this deployment. 1.36.0 adds two providers whose free models people
can pick, Runcrate and CoArena, beside OpenRouter, OrcaRouter and Google. Each person adds a key of
their own in Settings → Providers, where "How?" opens that provider's help page
(`/docs/keys/runcrate.html`, `/docs/keys/coarena.html`). This page is about the deployment's own two
keys: in `.env` for the live check, and on Vercel if you choose to share them.

**Who spends a deployment key.** Since 1.36.0 the deployment's model keys serve guests,
administrators and accounts on a paid plan only (`server/sharedModelKeys.js`); every other account
runs on keys of its own. So neither key is needed for people to use Runcrate or CoArena. Setting one
lets those three use that provider's free models without a key of their own, within the free-tier
rules in the README ("Free tiers").

## Owner checklist

1. Runcrate: an account with no credit and no card, made through GitHub sign-up; its key is `RUNCRATE_API_KEY` ([§1](#1-runcrate-runcrate_api_key)).
2. CoArena: an account with no credit; its key is `COARENA_API_KEY`, if you decide to share CoArena at all ([§2](#2-coarena-coarena_api_key)).
3. Both in `.env` for the live check; on Vercel, Production only, if the deployment should use them ([§3](#3-where-they-go)).
4. Run `scripts/providers-check.mjs` and make each change it names ([§4](#4-run-the-live-check)).
5. Optional: delete `KILO_API_KEY` ([§5](#5-kilo-is-gone)).

## 1. Runcrate: `RUNCRATE_API_KEY`

- **Where a key is made:** the Runcrate dashboard → Keys → API Keys → Create API Key (from Runcrate's docs). The clip on
  `/docs/keys/runcrate.html` shows the page as the owner recorded it on 2026-11-30.
- **The account must hold no credit and no card.** Runcrate's docs say that past the week's free allowance its free
  models are billed at half price to an account that holds credit, and to a Google-signup account with a card by
  automatic top-up. The code marks Runcrate as billing past its free allowance (`billsPastFree`) and tells a person so
  beside their own key; the deployment's own account is safe only by holding neither.
- **Sign up with GitHub.** On 2026-11-23 Runcrate's model list said its free tier needs a GitHub account at least 30 days
  old, and an account made through Google sign-up was refused free models until it added a card
  (`free_tier_card_required`). An account made through GitHub sign-up answered.
- **Its free allowance** is weekly and starts again on Mondays (its docs name no time zone; a refusal says when). Ephapse
  asks Runcrate on every request to keep no log of it (`X-Runcrate-Log: off`).
- **Guests** may be answered by Runcrate's free models on this key, like any free model on a deployment key.

## 2. CoArena: `COARENA_API_KEY`

- **Where a key is made:** coarena.ai/account/api (from CoArena's docs). The clip on `/docs/keys/coarena.html` shows the
  page as the owner recorded it on 2026-11-30.
- **Its free models** are three, named in `server/providers/registry.js` because CoArena's list marks none as free:
  `gpt-6-luna`, `gemini-3-8-flash` and `deepseek-v4-1-flash-1017`. Its limits, seen on 2026-11-23: 10 requests a minute,
  2 at once, and $1 of use a day at list prices, reset at 00:00 UTC.
- **No credit on the account.** A paid model is then refused with a 402, never billed.
- **What setting it means.** CoArena keeps every prompt and reply, may license them in datasets, and nothing sent can be
  withdrawn. Since 1.36.1 (owner, 2026-12-03) the administrators may suggest CoArena's free models, as top 1, 2 or 3
  and as CoArena's own pick; a turn may fall back to one; and guests follow the same suggestions and may pick CoArena's
  free models. On this key, then, CoArena receives a guest's message whenever the guest's model is CoArena's, and what
  an administrator or an account on a paid plan sends on a CoArena model, picked, suggested or fallen back to, with the
  work that follows their default model while it is CoArena's: never a paid model, and never for an account with Strict
  provider privacy unless it picked the model itself. All of them spend its one free plan together. Left unset, only
  people's own CoArena keys reach it, and the others give way to the next suggestion. Which of the two is the owner's
  choice.
- **Its prices.** CoArena's list gave prices per million tokens on 2026-11-23 and per token on 2026-12-03; since 1.36.1
  the app reads either (`server/models.js` `unitOf`). Each row also carries a `list_pricing`, about 1.67 times
  `pricing`, which the app does not read: which of the two CoArena bills is not confirmed.

## 3. Where they go

- **`.env`** at the repository's root, for the live check (§4) and a local server. `.env` is never committed.
- **Vercel** → the project → Settings → Environment Variables, **Production** only, then redeploy, if the deployment
  should use them. Preview deployments then have neither.

## 4. Run the live check

```bash
node --env-file="<path to .env>" scripts/providers-check.mjs            # both
node --env-file="<path to .env>" scripts/providers-check.mjs runcrate   # one: runcrate or coarena
```

For each provider whose key is set, it asks: the model list, with no key and with a wrong one, never the real key; the
key's own address and the figures it reports; one streamed answer from a free model; one tool call; a refused request
and its error code; and the key's shape. It prints PASS or FAIL per step and, for each fact the code holds, CONFIRMED or
what to change and where. It prints no key.

## 5. Kilo is gone

Kilo was dropped before 1.36.0 (owner, 2026-11-23). Nothing reads `KILO_API_KEY` any more: delete it from `.env` and from
Vercel when convenient.

## What has been seen live, and what has not

Seen live, with the owner's keys:

- **Runcrate** (2026-11-23 and 2026-11-24): the model list, the key's address, non-streamed and streamed answers from
  free models, tool calls, its 529 when busy, and `free_tier_card_required`.
- **CoArena** (2026-11-23 and 2026-11-24): the model list, the key's address and its figures, the three free models
  answering, a streamed tool call, and its limits.
- **Runcrate** (2026-12-03, an owner-approved probe on `deepseek-ai/DeepSeek-V4.1-Flash-1017`): `free_prompt_too_large`
  (413) for a 30,038-token prompt asking 1,017,520 output tokens, and 529 `overloaded` ("Free capacity is full right
  now") for a 37-token one asking the same; both answered when asking 131,072 or less. Since 1.36.1 no request asks
  for more (the CHANGELOG has the table).
- **CoArena** (2026-12-03): its prices moved from per million tokens to per token, and `scripts/providers-check.mjs`
  confirmed the app reads them right.

Not yet seen live:

- **Runcrate's other free-tier refusals,** read by their codes from its docs: `free_allowance_used`, `free_tier_paused`
  and `github_link_required`.
- **The key-making steps in words,** which `public/js/provider-facts.js` still marks "from docs, unconfirmed"; the
  recorded clips show the pages as they were on 2026-11-30.
