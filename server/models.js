import { getStore } from './store/index.js';
import { getApiKeys, ownModelsOff } from './settings.js';
import { hiddenModels, readProviderLive, keepProviderLive } from './providerLive.js';
import { CATALOG, resolveModel, priceOver } from './providers/catalog.js';
import { log } from './util/trace.js';
import { lastLocalHour } from './util/zone.js';
import { markedPrice } from './pricing.js';
import { AUTO_ROUTER } from './autoPick.js';
import { canonicalModel } from './modelRoutes.js';
import { isStealthModel } from './dataRoute.js';
import { openAiCompatibleIds, providerEntry } from './providers/registry.js';

// Where a provider in the table lists its models (registry.js `models.path`).
const modelsUrl = (id) => `${providerEntry(id).baseURL}${providerEntry(id).models.path}`;
const OPENROUTER_MODELS = modelsUrl('openrouter');
// A table provider's id in front of a library id (`openrouter/`, `coarena/`…): the ids are plain lowercase words.
const LIBRARY_PREFIX = new RegExp(`^(?:${openAiCompatibleIds().join('|')})/`);
const STALE_AFTER_MS = 25 * 60 * 60 * 1000; // a day plus the cron's ±59min slop

/**
 * Raised when `refreshLibrary` starts reading a source differently, so rows
 * written the old way do not wait for tomorrow's refresh. 2: OrcaRouter's
 * `-free` models were stored knowing nothing but their price (owner, 2026-11-04).
 */
const LIBRARY_SHAPE = 2;
const LIBRARY_SHAPE_SETTING = 'model_library_shape';

/** OrcaRouter's free tier as last published: the requests a day each lifetime spend unlocks. */
export const ORCA_FREE_SETTING = 'orcarouter_free_package';

// The free package as kept, held a few minutes in this instance: the same for everyone, published, and written once a day by the
// refresh below, while the provider layer asks after it on every free OrcaRouter call of every step (review, item 4). Forgotten when
// it is written here. A read that fails is not held.
const FREE_PACKAGE_MS = 5 * 60_000;
let freePackageHeld = null;
export async function orcaFreePackage(now = Date.now()) {
  if (freePackageHeld && freePackageHeld.until > now) return freePackageHeld.pack;
  const pack = await getStore().getSetting(ORCA_FREE_SETTING);
  freePackageHeld = { until: now + FREE_PACKAGE_MS, pack: pack ?? null };
  return freePackageHeld.pack;
}
export const forgetOrcaFreePackage = () => {
  freePackageHeld = null;
};

/**
 * The hour, on each person's own clock, by which the library is expected to be
 * fresh. The cron runs once a day on UTC; this is what makes "today's list"
 * mean today where the person is, and it is when a new-model notice is due.
 */
export const DAILY_REFRESH_HOUR = 6;

// Where the catalogue is pulled from, and under which provider each source is filed: every
// provider in the table, in its order. How each list is read is its entry's `models.shape`
// (`rowFacts`): OpenRouter's fields, which OrcaRouter's list shares, Runcrate's, CoArena's, or
// OpenAI's sparse rows. A list that needs a key is read on the deployment's key
// (`models.needsKey`, `envKey`), and not at all without one: its provider then has no models
// in the library, and the model browser no tab for it.
const CATALOGUE_SOURCES = openAiCompatibleIds().map((id) => ({ provider: id, url: modelsUrl(id), needsKey: providerEntry(id).models.needsKey }));

// The sources that can be read now, each with the headers to read it with. Read per refresh, so
// a deployment key set is used at the next one. No list needs a key today (both of the newer
// ones are open, checked 2026-11-23); the branch stays, tested, for one that will. A list that
// can no longer be read keeps the rows it had: only a list that answered prunes.
const readableSources = (sources = CATALOGUE_SOURCES, env = process.env) =>
  sources.flatMap((source) => {
    if (!source.needsKey) return [{ ...source, headers: {} }];
    const key = env[providerEntry(source.provider).envKey];
    return key ? [{ ...source, headers: { Authorization: `Bearer ${key}` } }] : [];
  });

/**
 * The shared model library.
 *
 * OpenRouter publishes its whole catalogue publicly, so the library refreshes
 * itself once a day rather than making anyone press a button. Anyone can also
 * paste a single model id — it is verified against the same catalogue and then
 * becomes selectable for everyone, which is the point: one person finding a
 * good free model makes it available to the whole deployment.
 */

/** Group a model under the vendor everyone actually thinks in terms of. */
export function familyOf(openRouterId) {
  const vendor = String(openRouterId).split('/')[0].toLowerCase();
  const known = {
    anthropic: 'anthropic',
    openai: 'openai',
    google: 'google',
    'google-vertex': 'google',
    'meta-llama': 'meta',
    // The same makers as some lists spell them (Runcrate's).
    'deepseek-ai': 'deepseek',
    'zai-org': 'z-ai',
    mistralai: 'mistral',
    deepseek: 'deepseek',
    qwen: 'qwen',
    'x-ai': 'xai',
    cohere: 'cohere',
    microsoft: 'microsoft',
    nvidia: 'nvidia',
    perplexity: 'perplexity',
  };
  return known[vendor] || vendor || 'other';
}

/** OpenRouter quotes USD per token; the app works in USD per million. */
const perMillion = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n * 1e6 : null;
};

/**
 * Keep only models that answer in plain text.
 *
 * A handful of OpenRouter models emit images or audio. The chat UI has no way
 * to show those, so importing them would just give people options that appear
 * to do nothing. Vision models are kept — they *read* images but still reply in
 * text, which works fine here.
 */
function isTextModel(entry) {
  const out = entry.architecture?.output_modalities;
  if (Array.isArray(out) && out.length) return out.length === 1 && out[0] === 'text';

  // Older entries only carry a "text+image->text" style string.
  const modality = entry.architecture?.modality || entry.modality;
  if (typeof modality === 'string') return modality.split('->')[1]?.trim() === 'text';

  // Nothing to go on: assume text, which is what almost everything is.
  return true;
}

/**
 * Keep only models that can call tools.
 *
 * Agent mode is the whole point of this app, and a model without tool support
 * silently degrades into a chatbot that promises to do things and then does
 * nothing. Offering one in the picker is worse than not listing it at all.
 */
function supportsTools(entry) {
  const params = entry.supported_parameters;
  // Absent field: assume yes rather than hiding a working model on a hunch.
  if (!Array.isArray(params)) return true;
  return params.includes('tools');
}

/**
 * Whether this app can talk to the model at all: it speaks Chat Completions.
 *
 * OrcaRouter lists its video, image, embedding and speech models beside the chat
 * ones, and many of those rows say nothing about what they output — so the two
 * checks above waved them through as text models with tools, and `kling/kling-v3`
 * sat in the picker waiting to fail. `supported_endpoint_types` says it plainly.
 * OpenRouter does not send the field, and everything it lists here is chat.
 */
function isChatModel(entry) {
  const types = entry?.supported_endpoint_types;
  if (!Array.isArray(types)) return true;
  return types.includes('openai');
}

// What a sparse list's ids give away when its rows say nothing else: a model that embeds,
// speaks, transcribes, draws or ranks, which a chat cannot use.
const NOT_CHAT = /(?:^|[/_.:-])(?:embed(?:ding)?s?|tts|whisper|transcri(?:be|ption)|dall-e|stable-diffusion|sdxl|flux|imagen?|rerank(?:er)?|moderation)(?:$|[/_.:-])/i;

const positive = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null);
const asNumber = (value) => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

// What a long prompt costs, from each length a row names (`pricing.overrides`, in the row's own unit,
// read by `unitOf`), shortest first, per million; null for a row with one price.
function priceOverOf(pricing, unit = 1) {
  const scaled = (value) => {
    const n = asNumber(value);
    return n == null ? null : Number((n * unit).toPrecision(12));
  };
  const steps = (Array.isArray(pricing?.overrides) ? pricing.overrides : [])
    .map((step) => ({ from: positive(step?.min_prompt_tokens), in: scaled(step?.prompt), out: scaled(step?.completion) }))
    .filter((step) => step.from && step.in != null && step.out != null)
    .sort((a, b) => a.from - b.from)
    .slice(0, 5);
  return steps.length ? steps : null;
}

// What a CoArena row's prices are multiplied by to be per million: 1,000,000 when both are below 0.001
// (per token), else 1 (per million). CoArena changed its unit between 2026-11-23 ("0.18") and 2026-12-03
// ("0.00000018"); the dearest per token is 0.00006 and the cheapest per million was 0.036, far from the line.
function unitOf(pricing) {
  const prompt = asNumber(pricing?.prompt);
  const completion = asNumber(pricing?.completion);
  return prompt != null && completion != null && prompt < 0.001 && completion < 0.001 ? 1e6 : 1;
}

// What one row of a provider's list says a model does, in that list's own words (its entry's
// `models.shape`): whether it is a chat model, takes tools, sees, hears or watches, reasons and
// at which levels, how much it writes, what it costs per million, and whether the list itself
// calls it free. Every reader of a row asks this, so no list is read in another list's words.
//   - 'openrouter' (OpenRouter, OrcaRouter): architecture, supported_parameters, pricing per token.
//   - 'openai': an id and little else; kept unless the id says it is not a chat model.
//   - 'features' (Runcrate, live 2026-11-23): input_modalities, output_modalities,
//     supported_features, max_output_length, pricing.input/output per million, free_tier.
//   - 'capabilities' (CoArena, live 2026-11-23): capabilities { tools, vision, efforts },
//     prices as strings, per million then and per token since 2026-12-03 (`unitOf` reads either).
//     Its rows also carry `list_pricing`, about 1.67 times `pricing`; it is not read, because which of
//     the two CoArena bills (and which its $1 a day counts) is not confirmed.
function rowFacts(entry, provider) {
  const list = providerEntry(provider)?.models;
  const id = String(entry?.id || '');
  const pricing = entry?.pricing || {};
  /** @type {{ priceIn: number | null, priceOut: number | null, priceOver: { from: number, in: number, out: number }[] | null }} */
  const perToken = { priceIn: perMillion(pricing.prompt), priceOut: perMillion(pricing.completion), priceOver: null };
  if (list?.shape === 'features') {
    const outputs = Array.isArray(entry.output_modalities) ? entry.output_modalities : null;
    const inputs = Array.isArray(entry.input_modalities) ? entry.input_modalities : [];
    const features = Array.isArray(entry.supported_features) ? entry.supported_features : null;
    const perMillionStated = typeof pricing.input === 'number' || typeof pricing.output === 'number';
    return {
      chat: outputs ? outputs.length === 1 && outputs[0] === 'text' : !NOT_CHAT.test(id),
      tools: features ? features.includes('tools') : true,
      vision: inputs.includes('image'),
      hears: inputs.includes('audio'),
      watches: inputs.includes('video'),
      reasoning: features ? features.includes('reasoning') : null,
      efforts: null,
      maxOutput: positive(entry.max_output_length),
      ...(perMillionStated ? { priceIn: asNumber(pricing.input), priceOut: asNumber(pricing.output), priceOver: null } : perToken),
      // Free in its own word, and not while its free tier is paused.
      freeTier: entry.free_tier === true && entry.free_allowance?.paused !== true,
    };
  }
  if (list?.shape === 'capabilities') {
    const caps = entry.capabilities && typeof entry.capabilities === 'object' ? entry.capabilities : null;
    // The levels it takes, "none" left out: never asked of a model, which answered worse for it (2026-11-12).
    const efforts = Array.isArray(caps?.efforts) ? caps.efforts.map(String).filter((level) => /^[a-z]+$/.test(level) && level !== 'none') : null;
    const unit = unitOf(pricing);
    const scaled = (value) => {
      const n = asNumber(value);
      return n == null ? null : Number((n * unit).toPrecision(12));
    };
    return {
      chat: !NOT_CHAT.test(id),
      tools: typeof caps?.tools === 'boolean' ? caps.tools : true,
      vision: caps?.vision === true,
      hears: false,
      watches: false,
      reasoning: efforts ? efforts.length > 0 : caps?.reasoning_text === true ? true : null,
      efforts: efforts ? efforts.join(',') : null,
      maxOutput: positive(entry.max_output_tokens ?? caps?.max_output_tokens),
      priceIn: scaled(pricing.prompt),
      priceOut: scaled(pricing.completion),
      priceOver: priceOverOf(pricing, unit),
    };
  }
  const sparse = list?.shape === 'openai';
  return {
    chat: sparse ? !NOT_CHAT.test(id) : isChatModel(entry) && isTextModel(entry),
    tools: sparse ? true : supportsTools(entry),
    vision: acceptsImages(entry),
    hears: takes(entry, 'audio'),
    watches: takes(entry, 'video'),
    reasoning: reasonsFor(entry),
    efforts: effortsOf(entry),
    maxOutput: maxOutputOf(entry),
    ...perToken,
  };
}

// Whether a provider's row is a model this app can offer: a chat model that takes tools, as its
// own list says (`rowFacts`). A provider whose Chat Completions take no tools has nothing to offer
// here at all.
function keeps(entry, provider) {
  if (providerEntry(provider)?.models?.tools === false) return false;
  // None of OrcaRouter's routers but the free one (the review's ruling, 1.36.0): `orcarouter/auto`, `fusion`, `pod`, a team's named
  // router would run with no cost shown before it does, and follow a conversation of their own (its session-affinity page). One already
  // in the library goes as a withdrawn model does: pruned, and a chat or a setting on it told so (modelRetirement.js).
  const id = String(entry?.id || '');
  if (provider === 'orcarouter' && /^orcarouter\//i.test(id) && !ORCA_FREE_ROUTERS.has(id)) return false;
  const facts = rowFacts(entry, provider);
  return facts.chat && facts.tools;
}

/** What `/v1/models` says when it has no date for a model: 20 July 2021, on most of them. */
const ORCA_PLACEHOLDER_DATE = 1_626_777_600;
/** OrcaRouter's router over the free tier: no price listed, and documented never to bill. */
const ORCA_FREE_ROUTERS = new Set(['orcarouter/free']);

/**
 * OrcaRouter's three lists, read as one.
 *
 * `/v1/models` is the list of what may be called, and it is the sparse one: a
 * `-free` id arrives with nothing but its price. Read alone, that made DeepSeek
 * V4.1 Flash (Free) a model of unknown window that cannot see, and with no window
 * and no output limit the reply budget fell to its cautious 4,096 tokens — the
 * owner's "cut off" notice on a model OrcaRouter gives 1M and 384K (2026-11-04).
 *
 * In order of who should know best, for each fact: the row itself; its row in
 * `/api/pricing`, the catalogue the site is drawn from; the paid model a free id
 * shadows (OrcaRouter's docs: "same weights and same capabilities", named by
 * `free_base_model` or the free package); and last, the same model on OpenRouter,
 * for the few OrcaRouter says nothing about at all.
 *
 * Facts only. The price stays the row's own: a free id is never given its paid
 * twin's price, and no other router's price is ever OrcaRouter's.
 *
 * @param {any[]} entries  `/v1/models` `data`
 * @param {{ details?: any[], freePackage?: any, siblings?: any[] }} [sources]
 *   each optional: a list that did not answer leaves its facts unknown, not wrong
 */
export function enrichOrcaCatalogue(entries, { details = [], freePackage = null, siblings = [] } = {}) {
  const detailOf = new Map(details.map((row) => [row.model_name, row]));
  const entryOf = new Map(entries.map((row) => [row.id, row]));
  const aliasBase = new Map((freePackage?.models || []).map((row) => [row.free_alias, row.base_model]));
  const siblingOf = new Map();
  for (const row of siblings) {
    const key = canonicalModel(row.id);
    // A paid listing over a free one, where both exist: it is the fuller row.
    if (!siblingOf.has(key) || !/:free$/.test(row.id)) siblingOf.set(key, row);
  }
  const known = (value) => value != null && value !== '' && !(Array.isArray(value) && !value.length);
  const first = (...values) => values.find(known) ?? null;
  const date = (value) => (Number(value) > 0 && Number(value) !== ORCA_PLACEHOLDER_DATE ? Number(value) : null);

  return entries.map((entry) => {
    const detail = detailOf.get(entry.id);
    const baseId = detail?.free_base_model || aliasBase.get(entry.id) || (/-free$/.test(entry.id) ? entry.id.replace(/-free$/, '') : null);
    const base = baseId ? entryOf.get(baseId) : null;
    const baseDetail = baseId ? detailOf.get(baseId) : null;
    const twin = siblingOf.get(canonicalModel(baseId || entry.id));
    const inputs = first(entry.architecture?.input_modalities, detail?.input_modalities, base?.architecture?.input_modalities, baseDetail?.input_modalities, twin?.architecture?.input_modalities);
    const outputs = first(entry.architecture?.output_modalities, detail?.output_modalities, base?.architecture?.output_modalities, baseDetail?.output_modalities, twin?.architecture?.output_modalities);
    return {
      ...entry,
      name: first(entry.name, detail?.display_name, base?.name, baseDetail?.display_name),
      description: first(entry.description, detail?.description, base?.description, baseDetail?.description),
      context_length: first(entry.context_length, entry.top_provider?.context_length, detail?.context_length, base?.context_length, baseDetail?.context_length, twin?.context_length),
      max_completion_tokens: first(entry.max_completion_tokens, entry.top_provider?.max_completion_tokens, detail?.max_completion_tokens, base?.max_completion_tokens, baseDetail?.max_completion_tokens, twin?.top_provider?.max_completion_tokens),
      architecture: { ...entry.architecture, ...(inputs ? { input_modalities: inputs } : {}), ...(outputs ? { output_modalities: outputs } : {}) },
      supported_parameters: first(entry.supported_parameters, detail?.supported_parameters, base?.supported_parameters, baseDetail?.supported_parameters, twin?.supported_parameters) ?? undefined,
      supported_endpoint_types: first(entry.supported_endpoint_types, detail?.supported_endpoint_types, base?.supported_endpoint_types, baseDetail?.supported_endpoint_types) ?? [],
      created: first(date(detail?.created), date(entry.created), date(baseDetail?.created), date(base?.created)) ?? 0,
      pricing: ORCA_FREE_ROUTERS.has(entry.id) && !entry.pricing ? { request: '0' } : entry.pricing,
    };
  });
}

/**
 * The free tier as OrcaRouter publishes it, kept short: each lifetime spend and
 * the requests it unlocks, and the few free ids with a ladder of their own. The
 * docs say to read these numbers rather than remember them, "they are tuned live".
 *
 * @returns {{ tiers: { minPaidUsd: number, rpm: number, rpd: number }[], models: Record<string, { minPaidUsd: number, rpm: number, rpd: number }[]> } | null}
 */
export function readFreePackage(data) {
  const tier = (row) => ({ minPaidUsd: Number(row?.min_paid_usd) || 0, rpm: Number(row?.rpm) || 0, rpd: Number(row?.rpd) || 0 });
  const tiers = (data?.free_tier?.tiers || []).map(tier).filter((row) => row.rpd > 0).sort((a, b) => a.minPaidUsd - b.minPaidUsd);
  if (!tiers.length) return null;
  const models = {};
  for (const row of data?.models || []) {
    if (!row?.free_alias) continue;
    if (Array.isArray(row.tiers) && row.tiers.length) models[row.free_alias] = row.tiers.map(tier).filter((t) => t.rpd > 0).sort((a, b) => a.minPaidUsd - b.minPaidUsd);
    else if (Number(row.override_rpd) > 0) models[row.free_alias] = [{ minPaidUsd: 0, rpm: Number(row.override_rpm) || 0, rpd: Number(row.override_rpd) }];
  }
  return { tiers, models };
}

/**
 * Whether the model can be shown a picture.
 *
 * Roughly half of the catalogue cannot, and the failure mode is not a worse
 * answer — the provider rejects the entire request, which arrives as a bare
 * "not found" with nothing to connect it to the attachment that caused it.
 * Knowing in advance is what lets the picker say so and the request explain
 * itself instead of falling over.
 */
function acceptsImages(entry) {
  const inputs = entry.architecture?.input_modalities;
  if (Array.isArray(inputs)) return inputs.includes('image');

  // Older entries only carry a "text+image->text" style string.
  const modality = entry.architecture?.modality || entry.modality;
  if (typeof modality === 'string') return /image/i.test(modality.split('->')[0] || '');

  return false;
}

/**
 * Whether the model reasons before it answers — and so whether the effort dial
 * means anything to it.
 *
 * Read from what the aggregator says the model accepts, not guessed from its
 * name. The adapter used to guess (`o1`, `gpt-5`, "thinking" in the id), which
 * missed DeepSeek R1, Qwen 3, GLM, gpt-oss and every Claude and Gemini reached
 * through OpenRouter — most of the reasoning models in the library, all of
 * which then ignored the dial entirely. Null when the source does not say.
 */
export function reasonsFor(entry) {
  const params = entry?.supported_parameters;
  if (!Array.isArray(params)) return null;
  return params.includes('reasoning') || params.includes('include_reasoning') || params.includes('reasoning_effort');
}

/**
 * The effort levels a model takes, as OpenRouter's catalogue says in its `reasoning`
 * block (read 2026-11-12): `supported_efforts` null means every level, absent means the
 * model exposes none (a switch at most), a list means those. Kept as text — 'any', '', or
 * 'low,medium,high' — and null when the source says nothing at all.
 */
export function effortsOf(entry) {
  const meta = entry?.reasoning;
  if (!meta || typeof meta !== 'object') return null;
  if (!('supported_efforts' in meta)) return '';
  if (meta.supported_efforts === null) return 'any';
  if (!Array.isArray(meta.supported_efforts)) return null;
  return meta.supported_efforts.map(String).filter((e) => /^[a-z]+$/.test(e)).join(',');
}

/**
 * The most output tokens this model will actually produce, when it says.
 *
 * Worth reading rather than assuming, because the assumption was wrong for a
 * eighth of the catalogue: every request asked for 32000 whatever the model was,
 * and `ai21/jamba-large-1.7` stops at 4096, `amazon/nova-lite-v1` at 5120, the
 * Qwen 3 family at 8192, DeepSeek at 16000. Asking a provider for more than it
 * has already published is at best ignored and at worst refused.
 *
 * Null when OpenRouter does not say, which is a real answer — see `resolveModel`,
 * which derives a conservative figure from the context length instead of
 * reaching for a constant.
 */
function maxOutputOf(entry) {
  // OpenRouter nests this under `top_provider`; OrcaRouter puts it at the top
  // level. Reading both keeps one function honest for two aggregators.
  const stated = Number(entry.top_provider?.max_completion_tokens ?? entry.max_completion_tokens);
  return Number.isFinite(stated) && stated > 0 ? stated : null;
}

/**
 * When the provider stops serving this model, as an ISO instant, or null.
 *
 * OpenRouter publishes `expiration_date` as a bare day ("2026-09-25") — the
 * "Going away September 25" on its model page — and a free variant's end date
 * is how a free model stops being free. Read as the start of that day in UTC,
 * the earliest reading of it: leaving a model in the Free list for an extra day
 * risks a turn that fails, or worse, one that is billed.
 */
export function expiryOf(entry) {
  const raw = entry?.expiration_date ?? entry?.expires_at ?? entry?.deprecation_date ?? null;
  if (raw == null || raw === '') return null;
  const text = String(raw).trim();
  const when = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : Date.parse(text);
  return Number.isFinite(when) ? new Date(when).toISOString() : null;
}

/** Whether the provider's own list says this model takes this kind of input. */
const takes = (entry, kind) => {
  const inputs = entry.architecture?.input_modalities;
  return Array.isArray(inputs) && inputs.includes(kind);
};

function normalise(entry, provider = 'openrouter') {
  const facts = rowFacts(entry, provider);
  let { priceIn, priceOut } = facts;
  // OrcaRouter prices a free model as `{request:"0"}` with no per-token cost,
  // where OpenRouter uses prompt/completion = 0. Read the request form as free
  // and as zero price, so it badges and sorts like any other free model instead
  // of being mistaken for paid and dropped from the Free tab.
  const requestPrice = Number(entry.pricing?.request);
  if (priceIn == null && priceOut == null && Number.isFinite(requestPrice) && requestPrice === 0) {
    priceIn = 0;
    priceOut = 0;
  }
  // Free is decided by the price and only by the price. The `:free` suffix in
  // the id is a naming convention, and a naming convention is not a promise —
  // trusting it would let a rename upstream quietly bill somebody. Each provider
  // says how it marks free (registry.js `isFree`): the routers by the price alone, Runcrate by
  // its list's own `free_tier`, CoArena by the three it names.
  const freeBy = providerEntry(provider)?.isFree || ((m) => m.priceIn === 0 && m.priceOut === 0);
  const isFree = freeBy({ id: entry.id, priceIn, priceOut, ...('freeTier' in facts ? { freeTier: facts.freeTier } : {}) });

  return {
    id: `${provider}/${entry.id}`,
    provider,
    model: entry.id,
    family: familyOf(entry.id),
    label: entry.name || entry.id,
    description: entry.description ? String(entry.description).slice(0, 600) : null,
    context: entry.context_length ?? entry.top_provider?.context_length ?? null,
    maxOutput: facts.maxOutput,
    priceIn,
    priceOut,
    priceOver: facts.priceOver,
    isFree,
    vision: facts.vision,
    hears: facts.hears,
    watches: facts.watches,
    reasoning: facts.reasoning,
    efforts: facts.efforts,
    reasoningMandatory: typeof entry.reasoning?.mandatory === 'boolean' ? entry.reasoning.mandatory : null,
    // `created` is a unix timestamp of when the model was published.
    releasedAt: entry.created ? new Date(entry.created * 1000).toISOString() : null,
    expiresAt: expiryOf(entry),
  };
}

/** Whether a normalised model or a stored row has reached its end date. */
export function hasExpired(model, now = Date.now()) {
  const at = model?.expiresAt ?? model?.expires_at ?? null;
  return at != null && new Date(at).getTime() <= now;
}

async function fetchCatalogue(url, label, headers = {}) {
  const res = await fetch(url, {
    headers: { Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${label} returned HTTP ${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json.data)) throw new Error(`${label} returned an unexpected shape.`);
  return json.data;
}

/**
 * OrcaRouter's two other lists, at the addresses its entry gives (`models.details`,
 * `models.freePackage`). Never throws: either one failing leaves the facts it held
 * unknown for a day, and the models themselves still listed.
 *
 * @param {{ details: string, freePackage: string }} lists
 */
async function orcaSources(lists) {
  const read = async (url, label) => {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`${label} returned HTTP ${res.status}`);
      return (await res.json())?.data ?? null;
    } catch (err) {
      log.warn('an OrcaRouter list did not answer', { list: label, error: String(err?.message || err).slice(0, 160) });
      return null;
    }
  };
  const [details, freePackage] = await Promise.all([read(lists.details, 'pricing'), read(lists.freePackage, 'free package')]);
  return { details: Array.isArray(details) ? details : [], freePackage: freePackage && typeof freePackage === 'object' ? freePackage : null };
}

/** The OpenRouter catalogue alone — the one `addModelById` still checks against. */
const fetchOpenRouterCatalogue = () => fetchCatalogue(OPENROUTER_MODELS, 'OpenRouter');

/**
 * Pull every catalogue source and upsert the union. Safe to run repeatedly.
 *
 * The sources are fetched independently: OrcaRouter being slow or down must not
 * cost the OpenRouter refresh, and the other way round. A source that fails is
 * logged and skipped, so the library keeps whatever it already had for that
 * provider rather than being emptied. Ids are provider-prefixed, so the two
 * never collide in the upsert.
 */
export async function refreshLibrary() {
  const sources = readableSources();
  // Beside the lists: what each provider's key says of its limits and the models it has off (providerLive.js).
  const live = readProviderLive();
  const lists = await Promise.allSettled(sources.map(({ provider, url, headers }) => fetchCatalogue(url, provider, headers)));
  const listOf = (name) => {
    const at = sources.findIndex((source) => source.provider === name);
    return lists[at]?.status === 'fulfilled' ? lists[at].value : null;
  };
  // Only asked when OrcaRouter's own list answered: there is nothing to add to otherwise.
  const orca = listOf('orcarouter') ? await orcaSources(providerEntry('orcarouter').models) : null;
  const freePackage = orca?.freePackage ? readFreePackage(orca.freePackage) : null;
  if (freePackage) {
    await getStore().setSetting(ORCA_FREE_SETTING, freePackage);
    forgetOrcaFreePackage();
  }

  /** @type {any[]} */
  const settled = lists.map((list, i) => {
    if (list.status !== 'fulfilled') return list;
    const { provider } = sources[i];
    // OrcaRouter's reader, for OrcaRouter's lists: their shapes are its own.
    const entries = provider === 'orcarouter' ? enrichOrcaCatalogue(list.value, { ...orca, siblings: listOf('openrouter') || [] }) : list.value;
    /*
     * A model already past its end date is not imported, even if the source
     * still lists it for a day or two afterwards — so it also falls to the
     * prune below, rather than lingering in the Free list.
     */
    const value = entries
      .filter((e) => keeps(e, provider))
      .map((e) => normalise(e, provider))
      .filter((m) => m.model && !hasExpired(m));
    return { status: 'fulfilled', value };
  });

  const models = [];
  /** Sources that actually answered, with everything they listed. */
  const answered = [];
  settled.forEach((result, i) => {
    const { provider } = sources[i];
    if (result.status === 'fulfilled') {
      models.push(...result.value);
      answered.push({ provider, ids: result.value.map((m) => m.id) });
    } else log.error('catalogue refresh failed', result.reason, { provider });
  });

  // Every source failing is a real failure — surface it so `refreshIfStale` can
  // keep the old library rather than stamping it as freshly, emptily refreshed.
  if (!models.length && settled.every((r) => r.status === 'rejected')) {
    throw new Error(settled.map((r) => r.reason?.message).join('; ') || 'No catalogue source answered.');
  }

  await getStore().upsertModels(models);
  await keepProviderLive(await live);

  /**
   * And forget what the source has stopped listing.
   *
   * A refresh used to be additive only, so the library was a record of every
   * model that had ever existed rather than of the ones that answer today.
   * Withdrawn models stayed in the picker indefinitely, and the account unlucky
   * enough to have one as its default could not send a message at all — every
   * request came back as the provider's 404.
   *
   * Only for a source that answered, and only when it listed something. A
   * provider that is down returns nothing or throws, and reading that as "every
   * model has been withdrawn" would empty the library on an outage — the one
   * failure worse than the one being fixed.
   */
  let dropped = 0;
  for (const { provider, ids } of answered) {
    if (!ids.length) continue;
    const gone = await getStore().pruneMissingModels(provider, ids);
    if (gone) log.info('models withdrawn upstream, removed', { provider, count: gone });
    dropped += gone;
  }

  // Only once every source was read this way: one that failed still holds old rows.
  if (settled.every((r) => r.status === 'fulfilled')) await getStore().setSetting(LIBRARY_SHAPE_SETTING, LIBRARY_SHAPE);

  const status = await getStore().modelLibraryStatus();
  return { imported: models.length, dropped, ...status };
}

/**
 * Refresh in the background if the library looks stale, and never let that
 * failure surface to the caller — a slow or down OpenRouter must not stop
 * someone opening the model picker.
 */
/**
 * @param {{ tz?: string|null, now?: Date }} [options]  `tz` is the asking
 *   person's zone. With one, the library also counts as stale when it was last
 *   refreshed before six this morning *their* time — so whoever opens the app
 *   first after their morning gets today's catalogue, prices and discounts,
 *   whatever hour the UTC cron happened to run.
 */
export async function refreshIfStale({ tz = null, now = new Date() } = {}) {
  const status = await getStore().modelLibraryStatus();
  const refreshed = status.refreshedAt ? new Date(status.refreshedAt).getTime() : 0;
  const age = refreshed ? now.getTime() - refreshed : Infinity;
  const beforeMorning = tz ? refreshed < lastLocalHour(DAILY_REFRESH_HOUR, tz, now).getTime() : false;
  // Rows written before this build read its sources this way, and only until one
  // refresh has run: a list that did not answer then is not asked again on every load.
  const shape = status.sparse ? await getStore().getSetting(LIBRARY_SHAPE_SETTING).catch(() => LIBRARY_SHAPE) : LIBRARY_SHAPE;
  if (age < STALE_AFTER_MS && !beforeMorning && Number(shape) === LIBRARY_SHAPE) return status;

  // One refresh at a time per instance: the first page loads after six each
  // morning arrive together, and each used to fetch and prune the whole library.
  refreshing ??= refreshLibrary().finally(() => {
    refreshing = null;
  });
  try {
    return await refreshing;
  } catch (err) {
    log.error('model library refresh failed', err);
    return status;
  }
}

/** The refresh in flight, shared by everyone who asks while it runs. */
let refreshing = null;

/**
 * Add one model by id, verifying it exists first. Accepts what people actually
 * paste: a bare id, our prefixed id, or a full openrouter.ai URL.
 */
export async function addModelById(rawId, userId) {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/^https?:\/\/openrouter\.ai\/(models\/)?/i, '')
    .replace(/^openrouter\//i, '')
    .replace(/\?.*$/, '')
    .replace(/\/+$/, '');

  if (!cleaned || !cleaned.includes('/')) {
    throw new Error(
      'Enter an OpenRouter model id such as "inclusionai/ling-3.0-flash:free", or paste its page URL.',
    );
  }

  const entries = await fetchOpenRouterCatalogue();
  const match = entries.find((e) => e.id.toLowerCase() === cleaned.toLowerCase());
  if (!match) {
    throw new Error(`OpenRouter has no model called "${cleaned}". Check the id and try again.`);
  }
  if (!isTextModel(match)) {
    throw new Error(
      `"${cleaned}" returns ${match.architecture?.output_modalities?.join(' and ') || 'non-text'} output, which this app cannot display. Only text models can be added.`,
    );
  }
  if (!supportsTools(match)) {
    throw new Error(
      `"${cleaned}" cannot call tools, so it would not be able to do anything in Agent mode — only talk about it. Pick a model whose OpenRouter page lists "tools" support.`,
    );
  }

  const model = { ...normalise(match), addedBy: userId };
  await getStore().upsertModels([model]);
  return model;
}

/**
 * Turn a model id into something the provider layer can run, consulting the
 * shared library for anything that is not a built-in.
 */
export async function resolve(id) {
  if (CATALOG.some((m) => m.id === id)) return resolveModel(id);
  const store = getStore();
  const row = await store.getSharedModel(id);
  if (row && !hasExpired(row)) return resolveModel(id, row);

  /**
   * The model has gone — past its end date, or no longer listed at all.
   *
   * A free period ends, a stealth preview closes, a provider withdraws a
   * model; every account that chose it would otherwise fail on every turn with
   * the provider's 404 — and so would every scheduled task and workflow on it.
   * It moves to the free router, and carries `retiredFrom` so the turn says so
   * out loud. Never to the paid version of the same model: that would start
   * billing somebody without asking. The account itself is moved to Auto by
   * `settleAccountModel` (modelRetirement.js) — this is the per-turn net. The router
   * runs only where Auto does: for an account it cannot run for, the door every
   * caller goes through (autoPick.js `resolveForUser`, `isRouterNet`) says the model
   * has gone instead, and the turn gives way (Task 5b fix round 2).
   *
   * "No longer listed" needs the library to know the provider: a row missing
   * from an empty library (a first deploy) is not a withdrawal. A `:free` id is
   * taken as gone even then, as it always was — free variants are what end.
   */
  const label = row?.label || String(id).replace(LIBRARY_PREFIX, '');
  if (row) return { ...AUTO_ROUTER, retiredFrom: label };
  const provider = String(id).split('/')[0];
  if (provider === 'openrouter' && /:free$/.test(String(id))) return { ...AUTO_ROUTER, retiredFrom: label };
  if (CATALOGUE_SOURCES.some((source) => source.provider === provider)) {
    const known = await store.listSharedModels({ provider, limit: 1 }).catch(() => []);
    if (known.length) return { ...AUTO_ROUTER, retiredFrom: label };
  }
  return resolveModel(id, null);
}

/**
 * The picker's data: built-in first-party models plus the shared library,
 * already filtered and sorted by the database. Without the models a provider has
 * turned off for whoever is asking (`userId`): off is not withdrawn, so they stay
 * in the library and only this list leaves them out (providerLive.js).
 *
 * @param {any} filters
 * @param {{ userId?: string | null }} [who]
 */
export async function browse(filters, { userId = null } = {}) {
  const store = getStore();
  const [rows, families, status, hidden] = await Promise.all([
    store.listSharedModels(filters),
    store.modelFamilies(),
    store.modelLibraryStatus(),
    (async () => hiddenModels(userId ? await ownModelsOff(userId) : {}))().catch(() => new Set()),
  ]);
  const shared = rows.filter((m) => !hidden.has(m.id));

  return {
    // Every price here is what the person pays: the provider's rate plus this
    // service's share (see pricing.js). The stored rate stays the provider's.
    builtin: CATALOG.map((m) => (m.price ? { ...m, price: markedPrice(m.price) } : m)),
    models: shared.map((m) => ({
      id: m.id,
      provider: m.provider,
      model: m.model,
      family: m.family,
      label: m.label,
      description: m.description,
      context: m.context ? Number(m.context) : null,
      price: m.price_in == null ? null : markedPrice({ in: Number(m.price_in), out: Number(m.price_out) }),
      // What a longer prompt costs, where its list says so (schema 55).
      priceOver: priceOver(m)?.map((step) => ({ from: step.from, price: markedPrice({ in: step.in, out: step.out }) })) ?? null,
      isFree: m.is_free,
      vision: !!m.vision,
      hears: !!m.hears,
      watches: !!m.watches,
      stealth: isStealthModel({ model: m.model }),
      releasedAt: m.released_at,
      // Shown as "Going away <date>" in the picker, the way OpenRouter does.
      expiresAt: m.expires_at ? new Date(m.expires_at).toISOString() : null,
    })),
    families: families.map((f) => ({ family: f.family, count: f.count, free: f.free })),
    status,
  };
}

/* ── does this model actually work with my key ──────────────────────── */

/**
 * Listing a model and being allowed to call it are different questions.
 *
 * Google's `ListModels` still returns `gemini-2.5-flash` long after it stopped
 * accepting new keys — a call to it comes back 404 "no longer available to new
 * users". So the catalogue cannot be audited by reading a list: every entry has
 * to be *called*, with the smallest request the provider will accept, using the
 * key the account actually holds.
 *
 * One token in, one token out, per model. That is a fraction of a cent for an
 * answer that is otherwise discovered halfway through somebody's work.
 */
const PROBES = {
  async anthropic(key, model, signal) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
      signal,
    });
    return res;
  },
  async openai(key, model, signal) {
    return fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, max_completion_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
      signal,
    });
  },
  async google(key, model, signal) {
    // In a header rather than `?key=`: a query string lands in proxy logs and
    // error traces, and this probe exists to be run when something is already
    // going wrong. Same call, same result — see embedGoogle in rag.js.
    return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        generationConfig: { maxOutputTokens: 1 },
      }),
      signal,
    });
  },
  async openrouter(key, model, signal) {
    return fetch(`${providerEntry('openrouter').baseURL}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
      signal,
    });
  },
};

// What a probe was answered, read for what it means and shown to nobody (Task 2c, review I-6): an error's own words, or ''.
async function wordsOf(res) {
  try {
    const json = JSON.parse(await res.text());
    const error = json?.error ?? json?.choices?.[0]?.error;
    return { failed: !res.ok || !!error, words: String(error?.message || error?.detail || json?.message || '') };
  } catch {
    return { failed: !res.ok, words: '' };
  }
}

/**
 * Check every built-in model against the keys this account holds.
 *
 * @returns `[{ id, provider, label, state, reason }]` where `state` is
 *   'ok' · 'gone' · 'refused' · 'no key' · 'unreachable'
 */
export async function auditCatalog(userId, { timeoutMs = 20_000 } = {}) {
  const byProvider = new Map();
  for (const entry of CATALOG) {
    if (!byProvider.has(entry.provider)) byProvider.set(entry.provider, []);
    byProvider.get(entry.provider).push(entry);
  }

  const results = [];

  for (const [provider, entries] of byProvider) {
    const [key] = await getApiKeys(userId, provider).catch(() => []);
    if (!key) {
      for (const entry of entries) {
        results.push({ ...summarise(entry), state: 'no key', reason: `No ${provider} key on this account.` });
      }
      continue;
    }

    // In parallel: they are independent, and a serial pass over a dozen models
    // is a button somebody presses once and never again.
    const checked = await Promise.all(
      entries.map(async (entry) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await PROBES[provider](key.key, entry.model, controller.signal);
          // An answered line is not an answer: OpenRouter's says 200 as soon as a request is accepted, and a failure after that
          // is a body with an error in it and no reply (its errors page, read 2026-11-24).
          const { failed, words } = await wordsOf(res);
          if (!failed) return { ...summarise(entry), state: 'ok', reason: '' };
          // 404 and "no longer available" are the model being gone; 401/402/429
          // are the key, and saying which is the difference between changing a
          // model and topping up an account.
          const gone = res.status === 404 || /not found|no longer available|does not exist|deprecat/i.test(words);
          return { ...summarise(entry), state: gone ? 'gone' : 'refused', reason: `HTTP ${res.status}` };
        } catch (err) {
          return { ...summarise(entry), state: 'unreachable', reason: err.name === 'AbortError' ? 'Timed out.' : 'It could not be reached.' };
        } finally {
          clearTimeout(timer);
        }
      }),
    );
    results.push(...checked);
  }

  return results;
}

const summarise = (entry) => ({
  id: entry.id,
  provider: entry.provider,
  model: entry.model,
  label: entry.label,
});

/** Exposed for the suite that pins how each aggregator's /models shape is read. */
export const __testing = { normalise, maxOutputOf, acceptsImages, expiryOf, hasExpired, enrichOrcaCatalogue, isChatModel, readFreePackage, CATALOGUE_SOURCES, readableSources, keeps, rowFacts };
