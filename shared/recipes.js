/**
 * Default health verdict per rating (1-5), used when a recipe has no note of its own.
 * @type {Record<number, string>}
 */
export const HEALTH_NOTES = {
  1: 'Total suicide — call an ambulance (but after seconds).',
  2: 'Cholesterol bomb — deliciously reckless comfort food.',
  3: 'Worth the calories — balanced enough to look the other way.',
  4: 'Clean-ish gains — mostly saintly with a tasty twist.',
  5: 'Pure saint — your doctor would frame this recipe.',
};

/**
 * @param {string} text
 * @returns {string}
 */
export function slugify(text) {
  return (
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || `item-${Date.now()}`
  );
}
