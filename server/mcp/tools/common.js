import * as z from 'zod';
import { AISLES } from '../../../shared/config.js';
import { ToolError } from '../hubStore.js';

export const aisleSchema = z.enum(AISLES).describe('Supermarket aisle the item is found in');

export const ingredientSchema = z.object({
  name: z.string().trim().min(1).max(120),
  amount: z.number().positive().max(100_000),
  unit: z
    .string()
    .trim()
    .max(20)
    .default('pcs')
    .describe('g, kg, ml, l, tsp, tbsp, pcs, can, pack, bottle, bunch or head'),
  aisle: aisleSchema,
});

export const idSchema = (what) => z.string().min(1).max(120).describe(`${what} ID`);

/** Lower-case without diacritics, so "rajciny" finds "Rajčiny". */
export const fold = (text) =>
  (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

/** Short unique suffix in the web app's ID style. */
export const idSuffix = () =>
  Date.now().toString(36).slice(-4) + Math.random().toString(36).slice(2, 5).padEnd(3, '0');

/** Copies only the fields the caller actually provided. */
export const defined = (fields) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

/**
 * Finds the items a caller named, by key or (accent-insensitive) name.
 * Fails on unknown names instead of silently skipping them.
 */
export function matchItems(items, wanted, keyOf) {
  const matched = new Set();
  const missing = [];
  for (const query of wanted) {
    const hits = items.filter((item) => keyOf(item) === query || fold(item.name) === fold(query));
    if (hits.length === 0) missing.push(query);
    for (const hit of hits) matched.add(hit);
  }
  if (missing.length > 0) {
    throw new ToolError(
      `Not found: ${missing.join(', ')}. Nothing was changed. Items: ${items.map((i) => i.name).join(', ') || 'none'}.`
    );
  }
  return matched;
}
