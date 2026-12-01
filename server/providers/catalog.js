import { openAiCompatibleIds, providerEntry, offeredKeyProviders } from './registry.js';

/**
 * Model catalog. IDs are `provider/model` so a conversation records exactly what
 * produced it.
 *
 * `price` is USD per 1M tokens and is only filled in where it is verified.
 * Where it is null the UI shows token counts instead of inventing a number —
 * users can always add a custom model or pull the live OpenRouter catalog.
 */
export const CATALOG = [
  // ---- Anthropic ------------------------------------------------------------
  {
    /**
     * The one to reach for on demanding reasoning and long-horizon agentic work
     * — which is most of what this app is for.
     *
     * `cacheRead` is the reason this entry carries an override at all. Fable
     * 5.1 reads a cached prompt at **2.5%** of the input rate rather than the
     * usual 10%, and the note on `cacheRates` below always said adding one of
     * these should be a data change rather than a code change. This is that
     * change. Getting it wrong in the other direction would overstate a
     * well-cached agentic conversation by four times on the cached portion,
     * which on a $10/MTok model is not a rounding error.
     *
     * Thinking is adaptive and always on here, so there is nothing to opt out
     * of; `effort` defaults to `high` exactly as the adapter already sends.
     * Verified against platform.claude.com/docs models overview, 2026-09-03.
     */
    id: 'anthropic/claude-fable-5-1',
    provider: 'anthropic',
    model: 'claude-fable-5-1',
    label: 'Claude Fable 5.1',
    context: 1_000_000,
    maxOutput: 128_000,
    thinking: true,
    price: { in: 10, out: 50 },
    cacheRead: 0.025,
    tags: ['flagship', 'agentic', 'reasoning'],
  },
  {
    id: 'anthropic/claude-opus-5',
    provider: 'anthropic',
    model: 'claude-opus-5',
    label: 'Claude Opus 5',
    context: 1_000_000,
    // 128k is what the model actually allows, and the adapter streams, which is
    // the condition attached to asking for an output that large. At 64_000 a
    // long report was being cut off half way for no reason but this line.
    maxOutput: 128_000,
    thinking: true,
    price: { in: 5, out: 25 },
    tags: ['flagship', 'agentic'],
  },
  {
    id: 'anthropic/claude-sonnet-5',
    provider: 'anthropic',
    model: 'claude-sonnet-5',
    label: 'Claude Sonnet 5',
    context: 1_000_000,
    maxOutput: 128_000,
    thinking: true,
    // $3/$15 was Sonnet 4.6's price, carried over by mistake — every Sonnet 5
    // estimate read 50% high. Checked against platform.claude.com/docs pricing
    // on 2026-09-02, which also records that the increase to $3/$15 once
    // scheduled for 2026-09-01 was cancelled and $2/$10 is now the standard.
    price: { in: 2, out: 10 },
    tags: ['balanced'],
  },
  {
    id: 'anthropic/claude-opus-4-8',
    provider: 'anthropic',
    model: 'claude-opus-4-8',
    label: 'Claude Opus 4.8',
    context: 1_000_000,
    maxOutput: 64_000,
    thinking: true,
    price: { in: 5, out: 25 },
    tags: [],
  },
  {
    id: 'anthropic/claude-haiku-4-5',
    provider: 'anthropic',
    model: 'claude-haiku-4-5',
    label: 'Claude Haiku 4.5',
    context: 200_000,
    /**
     * 64k, not the 32k this said.
     *
     * Understating a model's output cap is not the safe direction it looks
     * like: this is the model `roleModel.js` routes compaction to, and
     * compaction is the largest prompt the app sends. A summary of a long
     * conversation was being cut off at half the length the model would have
     * allowed — and a truncated summary silently loses the decisions the rest
     * of the conversation rests on. Checked against platform.claude.com/docs
     * models overview, 2026-09-03.
     */
    maxOutput: 64_000,
    // Haiku 4.5 predates adaptive thinking and rejects `output_config.effort`.
    thinking: false,
    effort: false,
    price: { in: 1, out: 5 },
    tags: ['fast', 'cheap'],
  },

  // ---- OpenAI ---------------------------------------------------------------
  {
    id: 'openai/gpt-5',
    provider: 'openai',
    model: 'gpt-5',
    label: 'GPT-5',
    context: 400_000,
    maxOutput: 32_000,
    price: null,
    tags: ['flagship'],
  },
  {
    id: 'openai/gpt-5-mini',
    provider: 'openai',
    model: 'gpt-5-mini',
    label: 'GPT-5 mini',
    context: 400_000,
    maxOutput: 32_000,
    price: null,
    tags: ['fast'],
  },
  {
    id: 'openai/gpt-4.1',
    provider: 'openai',
    model: 'gpt-4.1',
    label: 'GPT-4.1',
    context: 1_000_000,
    maxOutput: 32_000,
    price: null,
    tags: [],
  },
  {
    id: 'openai/o4-mini',
    provider: 'openai',
    model: 'o4-mini',
    // Still offered until the date, because it is still cheaper and still works;
    // the label says it is going so nobody picks it fresh. See RETIREMENTS.
    label: 'o4-mini (retiring 23 Oct 2026)',
    context: 200_000,
    maxOutput: 32_000,
    price: null,
    tags: ['reasoning', 'retiring'],
  },
  {
    // The replacement OpenAI names for o4-mini. Every figure below was read from
    // https://developers.openai.com/api/docs/models/gpt-5.6-terra on 2026-09-14:
    // 1,050,000 context, 128,000 max output, $2 in / $12 out per 1M, cached input
    // $0.20 — a tenth of input, which is `CACHE_READ_RATE`, so no override.
    id: 'openai/gpt-5.6-terra',
    provider: 'openai',
    model: 'gpt-5.6-terra',
    label: 'GPT-5.6 Terra',
    context: 1_050_000,
    maxOutput: 128_000,
    price: { in: 2, out: 12 },
    tags: ['reasoning'],
  },

  /* ---- Google ---------------------------------------------------------------
   *
   * The aliases, not the version numbers.
   *
   * `gemini-2.5-flash` shipped here as a built-in and stopped working — not
   * removed, but restricted: Google's own `ListModels` still returns it, and a
   * call to it answers *"no longer available to new users"*. A named version is
   * a catalogue entry with an expiry date nobody is told about, and the first
   * anybody hears of it is a wall of JSON halfway through a sentence.
   *
   * `-latest` is Google's answer to that: a pointer that moves as models rotate.
   * The context limits below are what the account's own `ListModels` reported
   * rather than anything remembered. `auditCatalog` (POST /api/models/audit)
   * calls each of these with your key, because being listed and being callable
   * are different questions.
   */
  {
    id: 'google/gemini-pro-latest',
    provider: 'google',
    model: 'gemini-pro-latest',
    label: 'Gemini Pro (latest)',
    // ai.google.dev: sound and video go inline, the same as a picture.
    hears: true,
    watches: true,
    context: 1_048_576,
    maxOutput: 64_000,
    price: null,
    tags: ['flagship'],
  },
  {
    id: 'google/gemini-flash-latest',
    provider: 'google',
    model: 'gemini-flash-latest',
    label: 'Gemini Flash (latest)',
    hears: true,
    watches: true,
    context: 1_048_576,
    maxOutput: 64_000,
    price: null,
    tags: ['fast'],
  },
  {
    id: 'google/gemini-flash-lite-latest',
    provider: 'google',
    model: 'gemini-flash-lite-latest',
    label: 'Gemini Flash-Lite (latest)',
    hears: true,
    watches: true,
    context: 1_048_576,
    maxOutput: 64_000,
    price: null,
    tags: ['fast', 'cheap'],
  },
];

export const PROVIDERS = {
  anthropic: { label: 'Anthropic', keyHint: 'sk-ant-…', console: 'https://console.anthropic.com/settings/keys' },
  openai: { label: 'OpenAI', keyHint: 'sk-…', console: 'https://platform.openai.com/api-keys' },
  google: { label: 'Google Gemini', keyHint: 'AIza… or AQ.…', console: 'https://aistudio.google.com/apikey' },
  // The OpenAI-compatible ones, from their table (registry.js). Only these three fields:
  // this object goes to the browser as it is (`keyProviderMeta`).
  ...Object.fromEntries(
    openAiCompatibleIds().map((id) => {
      const entry = providerEntry(id);
      return [id, { label: entry.label, keyHint: entry.keyHint, console: entry.console }];
    }),
  ),
};

/**
 * The providers Settings offers a key for.
 *
 * Claude and GPT both come through OpenRouter and OrcaRouter, so a key of
 * Anthropic's or OpenAI's own was a second way to the same models, with tabs
 * of its own in the model browser to match (owner, 2026-10-25: removed "to
 * optimise"). The adapters stay: a deployment-wide key still works, and so does
 * a conversation already running on one of their models. Google, then each
 * provider in the table that says `offeredInSettings` (registry.js).
 */
export const OFFERED_KEY_PROVIDERS = offeredKeyProviders();

/**
 * The key rows Settings draws for this account: the offered providers, and any
 * other the account holds a key of its own for — so a key saved before is still
 * seen, and can be taken away. A deployment-wide key alone is not a reason.
 *
 * @param {Record<string, { own?: boolean }>} status  from `providerStatus`
 */
export function keyProviderMeta(status = {}) {
  return Object.fromEntries(
    Object.entries(PROVIDERS).filter(([id]) => OFFERED_KEY_PROVIDERS.includes(id) || status?.[id]?.own === true),
  );
}

/**
 * How many output tokens to allow a library model, when nobody has said.
 *
 * OpenRouter publishes a real figure for most models and it is stored; this is
 * for the rest. Half the context window, floored at 1024 and capped at the
 * 32000 the adapters used to assume unconditionally.
 *
 * Deriving it rather than reaching for the constant matters in both directions.
 * `openai/gpt-4` has an 8191-token window, so asking for 32000 output was asking
 * for four times the whole context. And a 1M-context model does not have a 1M
 * output budget either — the two numbers are unrelated, which is exactly why
 * guessing one from the other has to stay conservative.
 */
function derivedMaxOutput(context) {
  const window = Number(context);
  /*
   * Unknown stays unknown. This returned 32,000 when the window was missing,
   * which turned "nothing is known about this model" into a *stated* output cap
   * before `outputBudget` ever saw the entry — so the cautious budget that
   * function applies to an entry stating nothing (PERF-010) was never reached on
   * the one path it was written for: an aggregator row with sparse metadata.
   * Measured before the fix: such a row resolved to maxOutput 32000 and an
   * output budget of 32000, unclamped (PERF-013).
   */
  if (!Number.isFinite(window) || window <= 0) return null;
  return Math.min(32_000, Math.max(1024, Math.floor(window / 2)));
}

/**
 * Resolve `provider/model` into a catalog entry.
 *
 * `sharedRow` is the matching row from the shared model library, when the
 * caller has already looked it up — that is where everything beyond the
 * built-in first-party models lives.
 */
/**
 * Built-in models their provider has scheduled for shutdown, and what replaces them.
 *
 * A built-in that stops existing does not fail gracefully: every account that
 * chose it as its default gets an error on every turn, from the day of the
 * shutdown, with nothing in the app to say why. This happened once already —
 * `gemini-2.5-flash` shipped here and stopped working — and it happened again
 * during this audit to `generate_image`, whose Imagen 4 endpoint had been shut
 * down for four weeks when it was found (GAP-008).
 *
 * The switch is dated rather than immediate. Before the date the retiring model
 * still works and is usually the cheaper one, which is why somebody chose it;
 * moving them early would change their bill for no reason. On and after the
 * date, an id listed here resolves to its replacement, carrying `retiredFrom` so
 * the loop can say so rather than switching silently.
 *
 * Each row names where the date came from, so the next person can re-check it.
 */
const RETIREMENTS = {
  'openai/o4-mini': {
    on: '2026-10-23',
    replacedBy: 'openai/gpt-5.6-terra',
    // "October 23, 2026 | o4-mini-2025-04-16 | o4-mini | gpt-5.6-terra", read 2026-09-14.
    source: 'https://developers.openai.com/api/docs/deprecations',
  },
};

/**
 * Whether a built-in model reasons, and so whether the effort dial reaches it.
 * Claude with adaptive thinking, every Gemini alias (all of them think), and
 * OpenAI's reasoning line; GPT-4.1 and Haiku 4.5 do not.
 */
function builtInReasons(entry) {
  if (entry.effort === false) return false;
  if (entry.provider === 'anthropic') return entry.thinking !== false;
  if (entry.provider === 'google') return true;
  return /^(o\d|gpt-5)/i.test(entry.model) || entry.tags?.includes('reasoning');
}

// What a long prompt costs on a library row (schema 55): [{ from, in, out }], shortest first, or null.
export function priceOver(row) {
  if (!row?.price_over) return null;
  try {
    const steps = JSON.parse(row.price_over);
    return Array.isArray(steps) && steps.length ? steps.map((step) => ({ from: Number(step.from), in: Number(step.in), out: Number(step.out) })) : null;
  } catch {
    return null;
  }
}

export function resolveModel(id, sharedRow = null) {
  const retirement = RETIREMENTS[id];
  if (retirement && Date.now() >= Date.parse(`${retirement.on}T00:00:00Z`)) {
    return { ...resolveModel(retirement.replacedBy, null), retiredFrom: id };
  }

  // Every first-party model here reads images. They are the flagships of the
  // three vendors and all of them have for years.
  const found = CATALOG.find((m) => m.id === id);
  if (found) return { vision: true, reasoning: builtInReasons(found), ...found };

  if (sharedRow) {
    return {
      id: sharedRow.id,
      provider: sharedRow.provider,
      model: sharedRow.model,
      label: sharedRow.label || sharedRow.model,
      context: sharedRow.context ? Number(sharedRow.context) : null,
      // The provider's own figure where it published one, a conservative
      // fraction of the context window where it did not. Never the flat 32000
      // this used to be, which asked `openai/gpt-4` for four times its window.
      maxOutput: Number(sharedRow.max_output) || derivedMaxOutput(sharedRow.context),
      price:
        sharedRow.price_in == null
          ? null
          : { in: Number(sharedRow.price_in), out: Number(sharedRow.price_out) },
      ...(priceOver(sharedRow) ? { priceOver: priceOver(sharedRow) } : {}),
      // Roughly half the catalogue cannot be shown a picture, and sending one
      // anyway does not degrade the answer — the provider rejects the request.
      vision: !!sharedRow.vision,
      hears: !!sharedRow.hears,
      watches: !!sharedRow.watches,
      // True, false, or null for "the source did not say" — see `reasonsFor`.
      reasoning: sharedRow.reasoning == null ? null : !!sharedRow.reasoning,
      // The levels it takes ('any', '', or a list) and whether it must think (schema 48).
      efforts: sharedRow.efforts == null ? null : String(sharedRow.efforts),
      reasoningMandatory: sharedRow.reasoning_mandatory == null ? null : !!sharedRow.reasoning_mandatory,
      tags: [...(sharedRow.is_free ? ['free'] : []), ...(sharedRow.reasoning ? ['reasoning'] : [])],
    };
  }

  // A hand-typed `provider/model` for a provider we support still works, so
  // nobody is blocked waiting for the library to catch up.
  const slash = String(id || '').indexOf('/');
  if (slash > 0) {
    const provider = id.slice(0, slash);
    const model = id.slice(slash + 1);
    if (PROVIDERS[provider] && model.trim()) {
      return {
        id,
        provider,
        model,
        label: model,
        context: null,
        // Unknown, not 32000 — the same reason as `derivedMaxOutput`. A stated
        // figure here bypassed the cautious budget for a model nothing is known
        // about (PERF-013).
        maxOutput: null,
        price: null,
        // Unknown, so assumed capable: refusing to send an image to a model that
        // can take one is a worse mistake than the reverse, which now explains
        // itself rather than failing.
        vision: true,
        tags: ['custom'],
      };
    }
    // Naming a provider that does not exist is a typo, not a custom model, and
    // saying so here beats an opaque failure from an adapter that was never
    // going to be able to run it.
    if (!PROVIDERS[provider]) {
      throw new Error(
        `"${id}" names the provider "${provider}", which is not one of: ${Object.keys(PROVIDERS).join(', ')}.`,
      );
    }
  }
  throw new Error(`Unknown model "${id}". Pick one from the model browser.`);
}

/** Whether a resolved model costs nothing: the library says so, or it is priced at nothing. */
export const isFreeEntry = (entry) => !!entry?.tags?.includes('free') || (entry?.price?.in === 0 && entry?.price?.out === 0);

// Whether a resolved model may run on the deployment's own key while FREE_TIER_ONLY holds (providers/index.js), and for
// a guest whatever it says (guests.js): one priced at nothing, or Google's, whose free tier bills nothing unless the
// project turns billing on, and whose catalogue prices are the paid tier's. The one rule both ask.
export const freeOnDeploymentKey = (entry) => isFreeEntry(entry) || entry?.provider === 'google';

// Google's free tier, every Gemini model but the Pro ones: the one predicate the administrators' Google pick, a guest's
// models and the page share (public/js/key-guides.js). Narrower than the door above, which administrators and paid
// plans ride, and which lets a project with billing on bill them for Pro.
export { googleFreeTier } from '../../public/js/key-guides.js';

/**
 * What a cached prompt token costs, as a multiple of the ordinary input rate.
 *
 * Anthropic's published ratios, and the same shape everywhere else that bills
 * for caching at all. Reading from the cache is the whole reason to write to it:
 * a tenth of the price, against a quarter more paid once to put it there.
 */
const CACHE_READ_RATE = 0.1;
const CACHE_WRITE_RATE = 1.25;
// Both are per-model in principle — Fable 5.1 and Mythos 5.1 read at 0.025x —
// so an entry may say so. Nothing in this catalogue does yet; the override
// exists so that adding one of them is a data change rather than a code change.
const cacheRates = (entry) => ({
  read: Number.isFinite(entry?.cacheRead) ? entry.cacheRead : CACHE_READ_RATE,
  write: Number.isFinite(entry?.cacheWrite) ? entry.cacheWrite : CACHE_WRITE_RATE,
});

/**
 * Price a turn, taking cached prompt tokens at the rate they were actually
 * billed at.
 *
 * `usage.input` is the whole prompt — the gauge needs that — and `cacheRead` /
 * `cacheWrite` are subsets of it. Charging the full input rate for all three,
 * which is what this did before, overstates a well-cached agentic conversation
 * by close to ten times on the cached portion. That is not a rounding error on a
 * page whose only job is to tell somebody what they are spending.
 *
 * Defensive about the arithmetic: a provider that reports a cached count larger
 * than the prompt it belongs to must not produce a negative bill.
 */
export function estimateCost(entry, usage) {
  if (!entry?.price || !usage) return null;

  const total = usage.input || 0;
  const read = Math.min(usage.cacheRead || 0, total);
  const written = Math.min(usage.cacheWrite || 0, Math.max(0, total - read));
  const fresh = Math.max(0, total - read - written);

  const rate = cacheRates(entry);
  // A list that makes a long prompt dearer charges all of it at the dearer rate, from that length.
  const price = (entry.priceOver || []).findLast((step) => total >= step.from) || entry.price;
  const input = (fresh + read * rate.read + written * rate.write) / 1e6 * price.in;
  const output = (usage.output || 0) / 1e6 * price.out;
  return input + output;
}

/**
 * What a turn cost, preferring the provider's own figure over our arithmetic.
 *
 * `estimateCost` is exactly that — an estimate, from a price table somebody has
 * to keep current, and null for the large majority of the model library where
 * no price was ever verified. OpenRouter and OrcaRouter both report the real
 * billed amount, in dollars, on the final streamed chunk (`readUsage`). When
 * a provider has told us what it charged, believing it beats recomputing it:
 * the figure is right even for a model whose price we never knew, and it stays
 * right when a provider changes its rates without telling anybody.
 *
 * `source` travels with the number so the interface can be honest about which
 * of the two it is showing. "$0.0043" and "about $0.0043" are different claims,
 * and a usage page that cannot tell them apart is inviting somebody to trust
 * the wrong one.
 *
 * A free model's turn costs nothing whatever its list shows: Runcrate and CoArena list their
 * free models at the paid price, and an estimate from that billed nobody and told everybody
 * they had spent money (1.36.0, Task 2b). Unless the provider states a cost, which is the cost:
 * Runcrate bills a free model past its week's allowance, at half price, and says so.
 *
 * @returns {{usd: number, source: 'provider'|'estimate'}|null}
 *   null only when neither the provider said and nor we can work it out.
 */
export function priceTurn(entry, usage) {
  // A number, and not a null read as one: 0 is the provider saying the call was free (1.36.0, Task 2c).
  const stated = usage?.costUsd;
  if (typeof stated === 'number' && Number.isFinite(stated) && stated >= 0) return { usd: stated, source: 'provider' };

  if (usage && isFreeEntry(entry)) return { usd: 0, source: 'estimate' };

  const worked = estimateCost(entry, usage);
  return worked == null ? null : { usd: worked, source: 'estimate' };
}

// A turn's cost as it is said (1.36.0, Task 2c): every call of it added to `totals` as it ends, and what came of it. Nothing
// stated and no price to work from is not known, and is never said as 0; free is said only when every call of it was.
export function addCost(totals, entry, usage) {
  const priced = priceTurn(entry, usage);
  if (priced) {
    totals.cost += priced.usd;
    totals.known = true;
    if (priced.source === 'estimate') totals.estimated = true;
  } else totals.unknown = true;
  return priced;
}
export const costSaid = (totals) => ({
  priced: !!totals.known && (!totals.unknown || totals.cost > 0),
  free: !!totals.known && !totals.unknown && totals.cost === 0,
  // Part of it nobody priced: what is known is the least it was.
  atLeast: !!totals.unknown && totals.cost > 0,
});
