export const DRIVE_CONFIG = {
  rootFolderId: '1igs39UmlkhzMqOwuEFj3U53HPiaD9TpK',
  rootFolderName: 'family-hub',
  folders: {
    recipes: 'Recipes',
    winterTrips: 'Winter Trips',
    summerTrips: 'Summer Trips',
    settlements: 'Settlements & Balances',
  },
} as const;

// Ordered to match supermarket walking layout
export const AISLES = [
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
] as const;

export type Aisle = (typeof AISLES)[number];

export const DEFAULT_AISLE: Aisle = 'Pasta, Rice & Dry Goods';

export const AISLE_ICONS: Record<string, string> = {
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

const LEGACY_AISLE_MAP: Record<string, Aisle> = {
  produce: 'Vegetables',
  pantry: 'Pasta, Rice & Dry Goods',
  'meat & fish': 'Meat, Fish & Cheese',
  drinks: 'Beverages',
  household: 'Hygiene & Household',
  sweets: 'Chocolate & Biscuits',
  snacks: 'Chocolate & Biscuits',
};

export function normalizeAisle(aisle?: string): string {
  const raw = (aisle || '').trim();
  if (!raw) return DEFAULT_AISLE;
  if ((AISLES as readonly string[]).includes(raw)) return raw;
  return LEGACY_AISLE_MAP[raw.toLowerCase()] || raw;
}

export const RECIPE_CATEGORIES = [
  'Breakfast',
  'Lunch',
  'Dinner',
  'Dessert',
  'Snack',
] as const;
