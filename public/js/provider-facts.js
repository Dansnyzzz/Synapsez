// What the browser and the server both need to know about each provider that speaks
// OpenAI's Chat Completions on a host of its own, in the one place both read: the server's
// provider table (server/providers/registry.js) takes these, and so do Settings → Providers,
// the key guide, the model browser and the Usage page. A provider is added here and in the
// table, and nowhere else; test/provider-registry.test.mjs holds the two together.

// In the table's order. `keyShape` is null where a provider's keys have no shape it states.
// `note` is the locale key Settings shows under the provider's keys, or null. `console` is where
// a key is made, and `usage` where its figures are shown, when that is another page. `guide.clip`
// is null until its recording is made; the quick start's key card and its docs page show none meanwhile.
// `pickNote` is the locale key of the line the model picker shows on each of its models, for a
// provider that keeps what it is sent (registry.js `keepsWhatItIsSent`, test/provider-surfaces holds the
// two together): what it keeps, and what goes there with the account's default model (the owner,
// 2026-11-25: "Everything, with a notice"). Settings → People says it once under that provider's pick too.
// `limitsNote` is the locale key of the provider's own published limits for its free models, which the
// guide's model step shows for a free pick on it (the docs' key page states the same figures), or null.
// `freeModels`: a key of it gives free models, as its line in Settings and the guide says (`providers.about.*`, `onb.keys.about.*`);
// the chat's key card says "free" of it only then (key-guides.js).
export const PROVIDER_FACTS = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    keyHint: 'sk-or-v1-…',
    keyShape: /^sk-or-(v\d+-)?\S{6,}$/,
    console: 'https://openrouter.ai/keys',
    usage: 'https://openrouter.ai/settings/credits',
    site: 'openrouter.ai',
    note: 'keys.oneAccountOneKey',
    limitsNote: 'onb.3.limits',
    freeModels: true,
    guide: { clip: 'keys/openrouter', page: 'openrouter.ai/settings/keys', width: 1472, height: 920, steps: ['open', 'signin', 'create', 'copy', 'paste'] },
  },
  {
    id: 'orcarouter',
    label: 'OrcaRouter',
    // Its docs: "Every key starts with `sk-orca-`".
    keyHint: 'sk-orca-…',
    keyShape: /^sk-orca-\S{6,}$/,
    // Keys and spend both live in the dashboard (docs: getting-started/get-api-key).
    console: 'https://www.orcarouter.ai/console',
    site: 'orcarouter.ai',
    note: 'keys.oneWorkspace',
    limitsNote: null,
    freeModels: true,
    guide: { clip: 'keys/orcarouter', page: 'www.orcarouter.ai/console', width: 1472, height: 920, steps: ['open', 'signin', 'create', 'copy', 'paste'] },
  },
  {
    id: 'runcrate',
    label: 'Runcrate',
    // checked 2026-11-23: rc_live_ and 64 letters and digits.
    keyHint: 'rc_live_…',
    keyShape: /^rc_live_[A-Za-z0-9]{32,}$/,
    // from docs, unconfirmed: Dashboard → Keys → API Keys → Create API Key.
    console: 'https://runcrate.ai/dashboard',
    site: 'runcrate.ai',
    // Past the week's free allowance its free models bill an account with credit or a card.
    note: 'keys.runcrateBills',
    limitsNote: null,
    freeModels: true,
    guide: { clip: 'keys/runcrate', page: 'runcrate.ai/dashboard', width: 1472, height: 920, steps: ['open', 'signin', 'create', 'copy', 'paste'] },
  },
  {
    id: 'coarena',
    label: 'CoArena',
    // checked 2026-11-23: coa_ and 32 letters and digits.
    keyHint: 'coa_…',
    keyShape: /^coa_[A-Za-z0-9]{24,}$/,
    // from docs, unconfirmed: coarena.ai/account/api ("Free, no card").
    console: 'https://coarena.ai/account/api',
    site: 'coarena.ai',
    note: null,
    limitsNote: null,
    freeModels: true,
    // Its terms, read 2026-11-23: it stores every prompt and reply, may license them on, and "You cannot withdraw what you send."
    pickNote: 'models.pickNote.coarena',
    guide: { clip: 'keys/coarena', page: 'coarena.ai/account/api', width: 1472, height: 920, steps: ['open', 'signin', 'create', 'copy', 'paste'] },
  },
];

// The facts by provider id.
export const FACT_OF = new Map(PROVIDER_FACTS.map((fact) => [fact.id, fact]));
