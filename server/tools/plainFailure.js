import { log } from '../util/trace.js';
import { redactSecrets } from '../redact.js';
import { readGoogleError } from '../providers/googleErrors.js';

// A service behind a tool failing, said to the model in words it can act on (owner, 2026-11-19).
//
// The model passes on what it reads. Handed "Firecrawl answered HTTP 402: insufficient credits",
// it told the person which service Ephapse uses and how it is billed. So the service's own words
// (its name, its status, its body) go to the server log and nowhere else, and the model gets a
// sentence that says what happened in general terms and what to do next — including when the
// thing to do is not to try again (fix round 1: a refused argument, a spent day, a person's key).
//
// `what` is what could not be done, as a verb phrase: "make the picture", "search research papers
// and law". It names the ability, never the service. `instead` is another way to get it done, as
// an instruction: "use web_fetch on the pages instead". `args` names the arguments to check when
// the request itself was refused. `ownKey`, for a call on the person's own key, names where that
// key lives (Settings → Providers → …): they added it, so they can fix it. `keyAt`, where a key of their own would go, for a
// call on the deployment's: what to say when only a key the person adds could do it.

/** Whether an error came from a service behind a tool, rather than being one of this app's own sentences. */
export function fromAService(err) {
  if (!err || typeof err !== 'object') return false;
  return (
    Number.isInteger(err.status) ||
    Number.isInteger(err.statusCode) ||
    Number.isInteger(err.code) ||
    Number.isInteger(err.response?.status) ||
    /^(?:ApiError|FirecrawlError|FetchError|TimeoutError|AbortError)$/.test(String(err.name || ''))
  );
}

const statusOf = (err) => Number(err?.status || err?.statusCode || err?.response?.status || (Number.isInteger(err?.code) ? err.code : 0)) || 0;

// A model's limit as the provider layer read it (providers/index.js): a free allowance spent
// until a set time (`resetsAt`), or a provider that says it is overloaded — and the provider's
// own name for either, should its refusal arrive here unread (registry.js `readsError`).
// `resetsAt: 'week'` is a week's allowance that comes back on some other day than Monday.
function limitOf(err) {
  const named = `${err?.code ?? ''} ${err?.error?.code ?? ''} ${err?.error?.type ?? ''}`;
  if (err?.resetsAt === 'monday') return 'week';
  // Only the dispatcher knows a Monday when it is one; a refusal that never passed it names no day.
  if (err?.resetsAt === 'week' || /\bfree_allowance_used\b/.test(named)) return 'weekLater';
  if (err?.resetsAt === '00:00Z') return 'day';
  // A day's that comes back at some other hour than midnight UTC.
  if (err?.resetsAt === 'day') return 'dayLater';
  if (/\boverloaded\b/.test(named)) return 'overloaded';
  return null;
}

/** What kind of failure it was, read from its status and words. A spent day is checked before busy: both are 429s. */
function kindOf(err) {
  const status = statusOf(err);
  const said = String(err?.message || err || '');
  const limit = limitOf(err);
  if (limit === 'week' || limit === 'weekLater' || limit === 'day' || limit === 'dayLater') return 'spent';
  if (limit === 'overloaded') return 'busy';
  // A model that is not on Google's free tier at all: its limit of 0 is no allowance to wait out (task-2c-addendum.md, D).
  if (readGoogleError(err)?.why === 'billing') return 'billing';
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || /timed? ?out|aborted/i.test(said)) return 'slow';
  if (status === 402 || /per.?day|daily|limit:? ?0\b|credits?|payment|billing|insufficient/i.test(said)) return 'spent';
  if (status === 429 || /rate.?limit|too many requests|resource.?exhausted/i.test(said)) return 'busy';
  if (status === 401 || status === 403 || /api.?key|key not valid|permission|disabled|not been used|unauthori[sz]ed/i.test(said)) return 'key';
  if (status >= 400 && status < 500) return 'refused';
  return 'down';
}

/**
 * The model's sentence for a service's failure, as an Error to throw; the original goes to the log.
 *
 * @param {any} err
 * @param {{ what: string, instead?: string, args?: string, ownKey?: string, keyAt?: string, tool?: string }} said
 */
export function plainFailure(err, { what, instead = '', args = 'what was asked for', ownKey = '', keyAt = '', tool = 'tool' }) {
  log.warn(`${tool}: a service behind it failed`, {
    status: statusOf(err) || null,
    error: redactSecrets(String(err?.message || err || '')).text.slice(0, 300),
  });
  const or = instead ? `, or ${instead}` : '';
  const kind = kindOf(err);
  if (kind === 'slow') return new Error(`Could not ${what}: it did not answer in time. Try once more${or}.`);
  if (kind === 'busy') return new Error(`Could not ${what} right now: too many requests at once. Try again in a minute${or}.`);
  if (kind === 'billing' && ownKey) return new Error(`Could not ${what}: the key in ${ownKey} is on the free tier, which cannot do this; it needs billing turned on for that key's project. Do not try again now; tell the user.`);
  if (kind === 'billing' && keyAt) return new Error(`Could not ${what}: the shared key is on the free tier, which cannot do this. Do not try again now; tell the user they can add a key of their own with billing on in ${keyAt}.`);
  if (kind === 'billing') return new Error(`Could not ${what}: the key it runs on is on the free tier, which cannot do this. Do not try again now; tell the user it needs a key with billing on.`);
  if (kind === 'spent') return new Error(`Could not ${what}: the allowance for this period is used, so do not try again now${or}. Tell the user it can be done later.`);
  if (kind === 'key' && ownKey) return new Error(`Could not ${what}: the key in ${ownKey} was refused. Ask the user to check it there.`);
  if (kind === 'refused') return new Error(`Could not ${what}: the request was refused as asked. Check ${args} before trying again${or}.`);
  return new Error(`Could not ${what} just now. Try again in a moment${or}; if it fails again, tell the user it is unavailable right now.`);
}

/**
 * A model called inside a tool failing — extract's reader, a sub-agent, deep research's debate, a
 * picture's reader — said in one plain sentence with what the person can do. The provider's own
 * sentence names the deployment's key, its monthly limit or the router it went through; it goes
 * to the log. What a person's own failed turn shows them is not this: that is readableFailure.
 *
 * @param {any} err @returns {Error}
 */
export function modelFailure(err) {
  const said = String(err?.message || err || '');
  log.warn('a model called inside a tool failed', { error: redactSecrets(said).text.slice(0, 300) });
  if (/monthly limit|over this account/i.test(said)) {
    return new Error('The free allowance for this month is used. The user can add their own key in Settings → Providers.');
  }
  if (/free models only/i.test(said)) return new Error("This model needs the user's own key: Settings → Providers.");
  if (/^No API key for /i.test(said)) return new Error('This model needs an API key the account does not have. The user can add one in Settings → Providers.');
  if (/data from your Google account/i.test(said)) {
    return new Error("This conversation holds data from the user's Google account, which this model may not be sent. Tell the user to pick another model.");
  }
  // A free allowance that comes back at a known time: when, so nobody tries again before then.
  const limit = limitOf(err);
  if (limit === 'week') return new Error("This model's free allowance for the week is used, and it comes back next Monday. Do not try it again before then; tell the user, or use another model.");
  // No day named: only Monday's midnight is "next Monday" (Task 2b). The instant, where the error carries one.
  if (limit === 'weekLater') {
    const at = Date.parse(String(err?.until ?? err?.error?.free_tier?.resets_at ?? ''));
    return new Error(
      Number.isFinite(at)
        ? `This model's free allowance for the week is used, and it comes back ${new Date(at).toISOString()}. Do not try it again before then; tell the user, or use another model.`
        : "This model's free allowance for the week is used, and it comes back later. Do not try it again before then; tell the user, or use another model.",
    );
  }
  if (limit === 'day') return new Error("This model's free allowance for today is used, and it comes back after 00:00 UTC. Do not try it again before then; tell the user, or use another model.");
  if (limit === 'dayLater') return new Error("This model's free allowance for today is used, and it comes back later. Do not try it again now; tell the user, or use another model.");
  if (limit === 'overloaded') return new Error('The model is busy right now. Try again shortly.');
  // Refusals of something other than the key, by the dispatcher's own codes (providers/index.js).
  if (err?.code === 'model_off' || err?.code === 'free_paused') return new Error('This model is not available right now. Use another model.');
  if (err?.code === 'model_refused') return new Error("This model is not free on the user's key. Use a free model, or tell the user it needs credit.");
  if (/^refused_(?:card|github|terms)$/.test(String(err?.code || ''))) return new Error("The user's key needs a step on its provider's site before its free models answer. Tell the user to check it in Settings → Providers.");
  if (err?.code === 'refused_too_long') return new Error('This request is too long for the free model. Use another model, or a smaller request.');
  // What a refusal says of a key that is good, or of the message itself (Task 2c).
  if (err?.code === 'cut_off') return new Error('The model broke off before it finished. Try once more, or with a smaller request.');
  // Its code goes with it: a loop that would try the next one stops on it.
  if (err?.code === 'declined') return Object.assign(new Error('The model declined this request. Do not send it again as it is: say it another way, or use another model.'), { code: 'declined' });
  if (err?.code === 'not_taken') return new Error('The model\'s provider did not take this request as it was sent. Do not send it again as it is: make it smaller, leave out a file or a picture, or use another model.');
  if (err?.code === 'too_costly') return new Error("This request may cost more than the credit on the user's key covers. Make it smaller, or tell the user to add credit.");
  if (err?.code === 'shared_key') return new Error('This model cannot be answered with the shared key. Use another model, or tell the user to add their own key in Settings → Providers.');
  if (err?.code === 'capped') return new Error("The spending limit on the user's key is reached. Use another model, or tell the user to check the key's limit on its provider's site.");
  if (err?.code === 'model_not_yet') return new Error('This model is not available right now. Use another model.');
  if (err?.code === 'refused_credits' || err?.code === 'refused_payment' || err?.code === 'refused_unpaid') return new Error("The user's key has no credit for this model. Use a free model, or tell the user it needs credit.");
  if (err?.code === 'refused_permission' || err?.code === 'refused_not_allowed') return new Error("The user's key may not use this model. Use another model, or tell the user to check the key in Settings → Providers.");
  if (err?.code === 'refused_billing') return new Error("This model is not on the free tier of the user's key. Use another model, or tell the user the key needs billing for it.");
  if (err?.code === 'rate_limited' || statusOf(err) === 429 || /rate.?limit|too many requests/i.test(said)) {
    return new Error('The model is busy right now. Try again in a few minutes.');
  }
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || /timed? ?out|aborted/i.test(said)) {
    return new Error('The model did not answer in time. Try once more, or with a smaller request.');
  }
  if (/refused|invalid|unauthori[sz]ed|forbidden|has expired/i.test(said) || [401, 403].includes(statusOf(err))) {
    return new Error("The model's key was refused. The user can check their keys in Settings → Providers.");
  }
  return new Error('The model did not answer just now. Try again in a moment.');
}
