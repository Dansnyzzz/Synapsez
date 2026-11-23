// What the browser and the server both need to know about each provider that speaks
// OpenAI's Chat Completions on a host of its own, in the one place both read: the server's
// provider table (server/providers/registry.js) takes these, and so do Settings → Providers,
// the key guide, the model browser and the Usage page. A provider is added here and in the
// table, and nowhere else; test/provider-registry.test.mjs holds the two together.

// A JSON Web Token: three base64url parts, the first `{"` encoded.
const JWT = /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;

// In the table's order. `keyShape` is null where a provider's keys have no shape it states.
// `note` is the locale key Settings shows under the provider's keys, or null. `guide.clip`
// is null until its recording is made; the guide shows `POSTER` in its place meanwhile.
export const PROVIDER_FACTS = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    keyHint: 'sk-or-v1-…',
    keyShape: /^sk-or-(v\d+-)?\S{6,}$/,
    console: 'https://openrouter.ai/keys',
    site: 'openrouter.ai',
    note: 'keys.oneAccountOneKey',
    guide: { clip: 'keys/openrouter', page: 'openrouter.ai/settings/keys', width: 1280, height: 656, steps: ['open', 'signin', 'create', 'copy', 'paste'] },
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
    guide: { clip: 'keys/orcarouter', page: 'www.orcarouter.ai/console', width: 1280, height: 712, steps: ['open', 'signin', 'create', 'copy', 'paste'] },
  },
  {
    id: 'runcrate',
    label: 'Runcrate',
    // from docs, unconfirmed: "Authorization: Bearer rc_live_…"; the length and the characters after it are not stated.
    keyHint: 'rc_live_…',
    keyShape: /^rc_live_\S{8,}$/,
    // from docs, unconfirmed: Dashboard → Keys → API Keys → Create API Key.
    console: 'https://runcrate.ai/dashboard',
    site: 'runcrate.ai',
    note: null,
    guide: { clip: null, page: 'runcrate.ai/dashboard', width: 1280, height: 720, steps: ['open', 'signin', 'create', 'copy', 'paste'] },
  },
  {
    id: 'coarena',
    label: 'CoArena',
    // from docs, unconfirmed: "Authorization: Bearer …", its shape not stated — so no hint and no shape.
    keyHint: '',
    keyShape: null,
    // from docs, unconfirmed: coarena.ai/account/api ("Free, no card").
    console: 'https://coarena.ai/account/api',
    site: 'coarena.ai',
    note: null,
    guide: { clip: null, page: 'coarena.ai/account/api', width: 1280, height: 720, steps: ['open', 'signin', 'create', 'copy', 'paste'] },
  },
  {
    id: 'kilo',
    label: 'Kilo',
    // from docs, unconfirmed: "Authorization: Bearer <JWT>".
    keyHint: 'eyJ…',
    keyShape: JWT,
    // from docs, unconfirmed: app.kilo.ai → Your Profile (the personal account) → the key at the bottom.
    console: 'https://app.kilo.ai/profile',
    site: 'kilo.ai',
    note: null,
    guide: { clip: null, page: 'app.kilo.ai/profile', width: 1280, height: 720, steps: ['open', 'signin', 'create', 'copy', 'paste'] },
  },
];

// The facts by provider id.
export const FACT_OF = new Map(PROVIDER_FACTS.map((fact) => [fact.id, fact]));

// The still shown in a guide's clip slot while its recording is not made yet: a drawing, with no words in it.
export const POSTER = '/onboarding/keys/poster.svg';
