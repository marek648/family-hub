export const DRIVE_CONFIG = /** @type {const} */ ({
  rootFolderId: '1igs39UmlkhzMqOwuEFj3U53HPiaD9TpK',
  rootFolderName: 'family-hub',
  folders: {
    recipes: 'Recipes',
    winterTrips: 'Winter Trips',
    summerTrips: 'Summer Trips',
    settlements: 'Settlements & Balances',
  },
});

// Ordered to match supermarket walking layout
export const AISLES = /** @type {const} */ ([
  'Fruits',
  'Vegetables',
  'Spices & Oils',
  'Pasta, Rice & Dry Goods',
  'Sauces, Condiments & Canned',
  'Bakery',
  'Frozen',
  'Meat, Fish & Cheese',
  'Dairy & Eggs',
  'Hygiene & Household',
  'Beverages',
  'Pharmacy',
  'Chocolate & Biscuits',
]);

/** @typedef {(typeof AISLES)[number]} Aisle */

/** @type {Aisle} */
export const DEFAULT_AISLE = 'Pasta, Rice & Dry Goods';

/** @type {Record<string, string>} */
export const AISLE_ICONS = {
  Fruits: '🍎',
  Vegetables: '🥬',
  'Spices & Oils': '🧂',
  'Pasta, Rice & Dry Goods': '🍝',
  'Sauces, Condiments & Canned': '🥫',
  Bakery: '🥖',
  Frozen: '❄️',
  'Meat, Fish & Cheese': '🥩',
  'Dairy & Eggs': '🥛',
  'Hygiene & Household': '🧴',
  Beverages: '🥤',
  Pharmacy: '💊',
  'Chocolate & Biscuits': '🍫',
};

/** @type {Record<string, Aisle>} */
const LEGACY_AISLE_MAP = {
  produce: 'Vegetables',
  pantry: 'Pasta, Rice & Dry Goods',
  'meat & fish': 'Meat, Fish & Cheese',
  drinks: 'Beverages',
  household: 'Hygiene & Household',
  sweets: 'Chocolate & Biscuits',
  snacks: 'Chocolate & Biscuits',
};

/**
 * @param {string} [aisle]
 * @returns {string}
 */
export function normalizeAisle(aisle) {
  const raw = (aisle || '').trim();
  if (!raw) return DEFAULT_AISLE;
  if ((/** @type {readonly string[]} */ (AISLES)).includes(raw)) return raw;
  return LEGACY_AISLE_MAP[raw.toLowerCase()] || raw;
}

export const RECIPE_CATEGORIES = /** @type {const} */ ([
  'Breakfast',
  'Lunch',
  'Dinner',
  'Dessert',
  'Snack',
]);
