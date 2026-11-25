import { t } from './i18n.js';

// What is said of a key that was kept without its provider having answered for it (server keyIntake.js
// `checked`): that it could not be checked, and the cause when the provider gave one. Said wherever a
// key is saved. Nothing for one that was checked, or that there is nothing to ask about.

/**
 * @param {{ kind?: string, checked?: boolean | null, why?: string } | null | undefined} saved
 * @param {string} provider  its name, as the page says it
 */
export function uncheckedNote(saved, provider) {
  if (saved?.kind !== 'provider' || saved.checked !== false) return '';
  const cause = saved.why ? t(`usage.keyCause.${saved.why}`, { provider, key: t('freetier.provider.thisKey') }) : '';
  return [t('keys.unchecked'), cause].filter(Boolean).join(' ');
}
