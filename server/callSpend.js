import { record as recordUsage } from './usage.js';
import { priceTurn } from './providers/catalog.js';
import { log } from './util/trace.js';

// What one model call cost, as its provider stated it (1.36.0, Task 2c, review I-5): read off its `done` event, or off the error it
// failed with, words or none. A reply that broke off was paid for, and so was every attempt before the one that answered
// (providers/index.js `counted`). Booked only where there were words, the rest went past the deployment's monthly allowance.
export const statedBy = (ended) => [...(ended?.spentBefore || []), ...(ended?.usage ? [ended.usage] : [])];

// A call made beside a turn, with what it cost written down however it ends: here, so no caller has to know the ways it can fail.
// `onSpent` is for one that counts as well. The turn's own calls are counted where they are read (agent.js).
export async function* booked(events, { userId, entry, chatId = null, role, origin = null, onSpent = null }) {
  const write = async (ended) => {
    for (const usage of statedBy(ended)) {
      onSpent?.(usage);
      if (!userId) continue;
      await recordUsage(userId, { chatId, model: entry?.id, usage, costUsd: priceTurn(entry, usage)?.usd || 0, role, origin }).catch((err) =>
        log.error('usage not recorded', err, { role, model: entry?.id }),
      );
    }
  };
  try {
    for await (const event of events) {
      if (event.type === 'done') await write(event);
      yield event;
    }
  } catch (err) {
    await write(err);
    throw err;
  }
}
