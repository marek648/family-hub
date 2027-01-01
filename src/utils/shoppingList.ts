import { normalizeAisle } from '../config';
import type {
  GroceryBase,
  Ingredient,
  Recipe,
  ShoppingList,
  ShoppingListAmount,
  ShoppingListItem,
} from '../types';

const INGREDIENT_ALIASES: Record<string, string> = {
  'frozen corn': 'Frozen sweet corn',
  'fresh ginger (5 cm piece)': 'Fresh ginger',
};

const UNIT_ALIASES: Record<string, string> = {
  pc: 'pcs',
  piece: 'pcs',
  pieces: 'pcs',
  packs: 'pack',
  bottles: 'bottle',
  cans: 'can',
  bunches: 'bunch',
  heads: 'head',
  gram: 'g',
  grams: 'g',
  kilogram: 'kg',
  kilograms: 'kg',
  milliliter: 'ml',
  milliliters: 'ml',
  millilitre: 'ml',
  millilitres: 'ml',
  liter: 'l',
  liters: 'l',
  litre: 'l',
  litres: 'l',
  teaspoon: 'tsp',
  teaspoons: 'tsp',
  tablespoon: 'tbsp',
  tablespoons: 'tbsp',
};

const WHOLE_BUYABLE_UNITS = new Set(['pcs', 'bunch', 'head', 'can', 'pack', 'bottle']);

const UNIT_PRIORITY: Record<string, number> = {
  bottle: 1,
  pack: 2,
  can: 3,
  pcs: 4,
  head: 5,
  bunch: 6,
  kg: 7,
  g: 8,
  l: 9,
  ml: 10,
  tbsp: 11,
  tsp: 12,
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function normalizeIngredientName(raw: string): { key: string; displayName: string } {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  const lower = cleaned.toLowerCase();
  const aliased = INGREDIENT_ALIASES[lower];
  if (aliased) {
    return { key: aliased.toLowerCase(), displayName: aliased };
  }
  return { key: lower, displayName: cleaned };
}

export function normalizeUnit(raw?: string): string {
  const cleaned = (raw || '').trim().toLowerCase();
  if (!cleaned) return '';
  return UNIT_ALIASES[cleaned] || cleaned;
}

export function formatSingleAmount(amount: number, unit: string): string {
  const rounded = round2(amount);
  const formatted = Number.isInteger(rounded) ? String(rounded) : String(rounded);
  return unit ? `${formatted} ${unit}` : formatted;
}

export function formatShoppingItemAmount(item: Pick<ShoppingListItem, 'name' | 'amount' | 'unit' | 'extraAmounts'>): string {
  const nameLower = item.name.toLowerCase();
  const primaryUnit = normalizeUnit(item.unit);

  // Show helpful bulb count for garlic cloves on shopping lists
  let primaryText: string;
  if (nameLower.includes('garlic clove') && primaryUnit === 'pcs') {
    const cloves = Math.ceil(item.amount);
    if (cloves >= 6) {
      const bulbs = Math.ceil(cloves / 10);
      primaryText = `${cloves} cloves (~${bulbs} ${bulbs === 1 ? 'bulb' : 'bulbs'})`;
    } else {
      primaryText = `${cloves} ${cloves === 1 ? 'clove' : 'cloves'}`;
    }
  } else {
    primaryText = formatSingleAmount(item.amount, item.unit);
  }

  const extras = item.extraAmounts || [];
  if (extras.length === 0) return primaryText;

  // When buying a full bottle (e.g. olive oil, burger sauce), spoon amounts from recipes
  // are already covered by the bottle — display as "(incl. X tbsp)" instead of "+ X tbsp".
  const isBottle = primaryUnit === 'bottle';
  const includedParts: string[] = [];
  const addedParts: string[] = [];

  for (const extra of extras) {
    const u = normalizeUnit(extra.unit);
    const formatted = formatSingleAmount(extra.amount, extra.unit);
    if (isBottle && (u === 'tbsp' || u === 'tsp')) {
      includedParts.push(formatted);
    } else {
      addedParts.push(formatted);
    }
  }

  let result = primaryText;
  if (addedParts.length > 0) {
    result += ` + ${addedParts.join(' + ')}`;
  }
  if (includedParts.length > 0) {
    result += ` (incl. ${includedParts.join(' + ')})`;
  }
  return result;
}

interface PendingMergedItem {
  key: string;
  name: string;
  aisle: string;
  sources: string[];
  rawAmounts: ShoppingListAmount[];
}

function consolidateAmounts(rawAmounts: ShoppingListAmount[]): ShoppingListAmount[] {
  let grams = 0;
  let hasGrams = false;
  let ml = 0;
  let hasMl = false;
  let tsp = 0;
  let hasTsp = false;
  let hasTbsp = false;

  const otherByUnit = new Map<string, number>();

  for (const entry of rawAmounts) {
    const amt = Number(entry.amount) || 0;
    if (amt <= 0) continue;
    const u = normalizeUnit(entry.unit);

    if (u === 'g') {
      grams += amt;
      hasGrams = true;
    } else if (u === 'kg') {
      grams += amt * 1000;
      hasGrams = true;
    } else if (u === 'ml') {
      ml += amt;
      hasMl = true;
    } else if (u === 'l') {
      ml += amt * 1000;
      hasMl = true;
    } else if (u === 'tsp') {
      tsp += amt;
      hasTsp = true;
    } else if (u === 'tbsp') {
      tsp += amt * 3;
      hasTbsp = true;
    } else {
      otherByUnit.set(u, (otherByUnit.get(u) || 0) + amt);
    }
  }

  const results: ShoppingListAmount[] = [];

  for (const [u, total] of otherByUnit.entries()) {
    const finalAmt = WHOLE_BUYABLE_UNITS.has(u) ? Math.ceil(round2(total)) : round2(total);
    results.push({ amount: finalAmt, unit: u });
  }

  if (hasGrams) {
    results.push({ amount: round2(grams), unit: 'g' });
  }
  if (hasMl) {
    results.push({ amount: round2(ml), unit: 'ml' });
  }
  if (hasTsp || hasTbsp) {
    if (hasTbsp && !hasTsp) {
      results.push({ amount: round2(tsp / 3), unit: 'tbsp' });
    } else if (hasTbsp && hasTsp && tsp >= 3 && Math.abs((tsp / 3) * 2 - Math.round((tsp / 3) * 2)) < 0.01) {
      results.push({ amount: round2(tsp / 3), unit: 'tbsp' });
    } else {
      results.push({ amount: round2(tsp), unit: 'tsp' });
    }
  }

  results.sort((a, b) => {
    const pa = UNIT_PRIORITY[normalizeUnit(a.unit)] ?? 99;
    const pb = UNIT_PRIORITY[normalizeUnit(b.unit)] ?? 99;
    return pa - pb;
  });

  return results.length > 0 ? results : [{ amount: 1, unit: 'pcs' }];
}

export function buildMergedShoppingItems(
  entries: { ingredient: Ingredient; scale: number; sourceLabel: string }[],
  previousCheckedByKey?: Map<string, boolean>
): ShoppingListItem[] {
  const merged = new Map<string, PendingMergedItem>();

  for (const { ingredient, scale, sourceLabel } of entries) {
    const { key, displayName } = normalizeIngredientName(ingredient.name);
    if (!key) continue;

    const unit = normalizeUnit(ingredient.unit);
    const scaledAmount = round2((Number(ingredient.amount) || 0) * scale);
    const aisle = normalizeAisle(ingredient.aisle);

    const existing = merged.get(key);
    if (existing) {
      existing.rawAmounts.push({ amount: scaledAmount, unit });
      if (!existing.sources.includes(sourceLabel)) {
        existing.sources.push(sourceLabel);
      }
    } else {
      merged.set(key, {
        key,
        name: displayName,
        aisle,
        sources: [sourceLabel],
        rawAmounts: [{ amount: scaledAmount, unit }],
      });
    }
  }

  return Array.from(merged.values()).map((entry) => {
    const consolidated = consolidateAmounts(entry.rawAmounts);
    const [primary, ...rest] = consolidated;
    const item: ShoppingListItem = {
      key: entry.key,
      name: entry.name,
      amount: primary.amount,
      unit: primary.unit,
      aisle: entry.aisle,
      checked: previousCheckedByKey?.get(entry.key) ?? false,
      sources: entry.sources,
    };
    if (rest.length > 0) {
      item.extraAmounts = rest;
    }
    return item;
  });
}

function stripLeadingEmoji(label: string): string {
  // Remove leading non-alphanumeric emoji/symbol prefix followed by whitespace
  const idx = label.indexOf(' ');
  if (idx > 0 && idx <= 6) {
    const prefix = label.slice(0, idx);
    if (!/[a-zA-Z0-9]/.test(prefix)) {
      return label.slice(idx + 1).trim();
    }
  }
  return label.trim();
}

export function rebuildListFromCurrentData(
  list: ShoppingList,
  recipes: Recipe[],
  bases: GroceryBase[]
): { items: ShoppingListItem[]; matchedSources: number } {
  const checkedMap = new Map<string, boolean>();
  for (const item of list.items) {
    const { key } = normalizeIngredientName(item.name);
    if (item.checked) checkedMap.set(key, true);
  }

  const entries: { ingredient: Ingredient; scale: number; sourceLabel: string }[] = [];
  let matchedSources = 0;

  for (const src of list.sources) {
    const cleaned = stripLeadingEmoji(src);

    // Try recipe format: "Title (Np)"
    const servingsMatch = cleaned.match(/^(.*)\s+\((\d+)p\)$/);
    if (servingsMatch) {
      const titleCandidate = servingsMatch[1].trim().toLowerCase();
      const desiredServings = Number(servingsMatch[2]) || 2;
      const recipe = recipes.find((r) => r.title.trim().toLowerCase() === titleCandidate);
      if (recipe) {
        matchedSources++;
        const scale = desiredServings / Math.max(1, recipe.servings || 1);
        for (const ing of recipe.ingredients) {
          entries.push({ ingredient: ing, scale, sourceLabel: recipe.title });
        }
        continue;
      }
    }

    // Try base format: "Base Name"
    const base = bases.find((b) => b.name.trim().toLowerCase() === cleaned.toLowerCase());
    if (base) {
      matchedSources++;
      for (const ing of base.items) {
        entries.push({ ingredient: ing, scale: 1, sourceLabel: base.name });
      }
    }
  }

  // Preserve any manual "Quick add" items
  const quickAddItems = list.items.filter(
    (item) =>
      item.key.startsWith('extra-') ||
      (item.sources.length === 1 && item.sources[0] === 'Quick add')
  );

  const rebuilt = buildMergedShoppingItems(entries, checkedMap);
  const existingKeys = new Set(rebuilt.map((i) => i.key));
  for (const extra of quickAddItems) {
    const { key } = normalizeIngredientName(extra.name);
    if (!existingKeys.has(key)) {
      rebuilt.push({
        ...extra,
        aisle: normalizeAisle(extra.aisle),
      });
    }
  }

  return { items: rebuilt, matchedSources };
}
