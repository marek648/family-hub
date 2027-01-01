// Maps the JSON files kept in the family-hub Drive folder to Firestore documents.

/**
 * @typedef {import('../src/types').GroceryBase} GroceryBase
 * @typedef {import('../src/types').Recipe} Recipe
 * @typedef {import('../src/types').Settlement} Settlement
 * @typedef {{ uid: string; email: string; displayName: string }} Importer
 */

/**
 * @param {Partial<Recipe>} raw must have `id` and `title`
 * @param {{ existing?: Partial<Recipe> | null; driveImageId?: string; member: Importer; now: string }} ctx
 * @returns {Recipe}
 */
export function recipeFromDrive(raw, { existing, driveImageId, member, now }) {
  return {
    id: /** @type {string} */ (raw.id),
    title: /** @type {string} */ (raw.title),
    emoji: raw.emoji || '🍲',
    image: raw.image || '',
    ...(driveImageId ? { driveImageId } : {}),
    category: raw.category || 'Dinner',
    prepTime: raw.prepTime || '25 min',
    servings: Number(raw.servings) || 2,
    healthRating: Number(raw.healthRating) || 3,
    healthNote: raw.healthNote || '',
    description: raw.description || '',
    ingredients: Array.isArray(raw.ingredients) ? raw.ingredients : [],
    steps: Array.isArray(raw.steps) ? raw.steps : [],
    createdBy: existing?.createdBy || member.uid,
    createdByName: existing?.createdByName || member.displayName || member.email,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

/**
 * @param {Partial<GroceryBase>} raw must have `id` and `name`
 * @param {{ existing?: Partial<GroceryBase> | null; member: Importer; now: string }} ctx
 * @returns {GroceryBase}
 */
export function groceryBaseFromDrive(raw, { existing, member, now }) {
  return {
    id: /** @type {string} */ (raw.id),
    name: /** @type {string} */ (raw.name),
    emoji: raw.emoji || '🛒',
    description: raw.description || '',
    enabledByDefault: Boolean(raw.enabledByDefault),
    items: Array.isArray(raw.items) ? raw.items : [],
    createdBy: existing?.createdBy || member.uid,
    updatedAt: now,
  };
}

/**
 * Paid marks already set in the app win over the ones in the Drive file.
 * @param {Partial<Settlement>} raw must have `id` and `tripName`
 * @param {{ existing?: Partial<Settlement> | null; member: Importer; now: string }} ctx
 * @returns {Settlement}
 */
export function settlementFromDrive(raw, { existing, member, now }) {
  const paidById = new Map((existing?.transfers || []).map((t) => [t.id, Boolean(t.paid)]));
  return {
    id: /** @type {string} */ (raw.id),
    tripName: /** @type {string} */ (raw.tripName),
    date: raw.date || '',
    currency: raw.currency || 'EUR',
    totalCost: Number(raw.totalCost) || 0,
    notes: raw.notes || '',
    participants: raw.participants || [],
    transfers: (raw.transfers || []).map((t) => ({
      ...t,
      paid: paidById.get(t.id) ?? Boolean(t.paid),
    })),
    expenses: raw.expenses || [],
    createdBy: existing?.createdBy || member.uid,
    updatedAt: now,
  };
}
