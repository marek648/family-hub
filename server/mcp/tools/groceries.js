import * as z from 'zod';
import { normalizeAisle } from '../../../shared/config.js';
import { slugify } from '../../../shared/recipes.js';
import {
  buildShoppingListContent,
  formatShoppingItemAmount,
  groupItemsByAisle,
  rebuildListFromCurrentData,
} from '../../../shared/shoppingList.js';
import { ToolError } from '../hubStore.js';
import { aisleSchema, defined, idSchema, idSuffix, ingredientSchema, matchItems } from './common.js';

const itemNames = z.array(z.string().trim().min(1).max(140)).max(200);
const quickItemSchema = z.object({
  name: z.string().trim().min(1).max(120),
  amount: z.number().positive().max(100_000).default(1),
  unit: z.string().trim().max(20).default('pcs'),
  aisle: aisleSchema,
});

// Same shape as the app's "Quick add", which survives a list refresh.
const quickItem = ({ name, amount, unit, aisle }) => ({
  key: `extra-${Date.now()}-${idSuffix()}`,
  name,
  amount,
  unit,
  aisle,
  checked: false,
  sources: ['Quick add'],
});

export function registerGroceryTools({ tool, store, member, link }) {
  registerBaseTools({ tool, store, member });

  const byNewest = (a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '');
  const url = (id) => link({ tab: 'recipes', list: id });
  const listIdSchema = idSchema('Shopping list')
    .optional()
    .describe('Shopping list ID; leave out for the most recently updated list');

  async function resolveListId(listId) {
    if (listId) return listId;
    const [latest] = (await store.all('shoppingLists')).sort(byNewest);
    if (!latest) throw new ToolError('There is no shopping list yet. Create one first.');
    return latest.id;
  }

  const present = (list) => ({
    id: list.id,
    title: list.title,
    url: url(list.id),
    sources: list.sources,
    createdByName: list.createdByName,
    updatedAt: list.updatedAt,
    bought: `${list.items.filter((i) => i.checked).length}/${list.items.length}`,
    aisles: groupItemsByAisle(list.items).map(({ aisle, items }) => ({
      aisle,
      items: items.map((i) => ({
        name: i.name,
        amount: formatShoppingItemAmount(i),
        checked: i.checked,
        for: i.sources,
      })),
    })),
  });

  tool(
    'read',
    'list_shopping_lists',
    {
      title: 'List shopping lists',
      description: 'All shared shopping lists, most recently updated first, without their items.',
    },
    async () => ({
      lists: (await store.all('shoppingLists')).sort(byNewest).map((l) => ({
        id: l.id,
        title: l.title,
        updatedAt: l.updatedAt,
        bought: `${l.items.filter((i) => i.checked).length}/${l.items.length}`,
      })),
    })
  );

  tool(
    'read',
    'get_shopping_list',
    {
      title: 'Read a shopping list',
      description: 'Items grouped by aisle in walking order, with amounts and what is already bought.',
      input: z.object({ list_id: listIdSchema }),
    },
    async ({ list_id }) => present(await store.get('shoppingLists', await resolveListId(list_id)))
  );

  tool(
    'create',
    'create_shopping_list',
    {
      title: 'Create a shopping list',
      description:
        'Builds a shared list from recipes (scaled to servings), grocery bases and extra items, merging equal ingredients.',
      input: z.object({
        title: z.string().trim().min(1).max(120).optional().describe('Default: "Family Shop — <date>"'),
        recipes: z
          .array(
            z.object({
              recipe_id: idSchema('Recipe'),
              servings: z.int().min(1).max(50).optional().describe("Default: the recipe's own servings"),
            })
          )
          .max(40)
          .default([]),
        base_ids: z
          .array(idSchema('Grocery base'))
          .max(40)
          .optional()
          .describe('Leave out to include the bases enabled by default, as the app does; [] for none'),
        extra_items: z.array(quickItemSchema).max(100).default([]),
      }),
    },
    async ({ title, recipes, base_ids, extra_items }) => {
      const selected = await Promise.all(
        recipes.map(async ({ recipe_id, servings }) => {
          const recipe = await store.get('recipes', recipe_id);
          return { recipe, servings: servings ?? recipe.servings ?? 2 };
        })
      );
      const bases = base_ids
        ? await Promise.all([...new Set(base_ids)].map((id) => store.get('groceryBases', id)))
        : (await store.all('groceryBases')).filter((b) => b.enabledByDefault);
      const { sources, items } = buildShoppingListContent(selected, bases);
      const allItems = [...items, ...extra_items.map(quickItem)];
      if (allItems.length === 0) {
        throw new ToolError('The list would be empty. Add a recipe, a grocery base or extra items.');
      }
      const now = new Date();
      const today = now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
      const list = await store.create('shoppingLists', {
        id: `list-${now.getTime()}-${idSuffix()}`,
        title: title || `Family Shop — ${today}`,
        sources,
        items: allItems,
        createdBy: member.uid,
        createdByName: member.displayName,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
      return { created: present(list) };
    }
  );

  tool(
    'update',
    'update_shopping_list',
    {
      title: 'Edit a shopping list',
      description:
        'Adds, removes, ticks off or unticks items. Name existing items exactly as the list shows them. All changes are applied together or not at all.',
      input: z.object({
        list_id: listIdSchema,
        add: z.array(quickItemSchema).max(100).default([]),
        check: itemNames.default([]).describe('Items that are now bought'),
        uncheck: itemNames.default([]),
        remove: itemNames.default([]),
        uncheck_all: z.boolean().default(false).describe('Reset every tick before applying check'),
      }),
    },
    async ({ list_id, add, check, uncheck, remove, uncheck_all }) => {
      if (!uncheck_all && [add, check, uncheck, remove].every((a) => a.length === 0)) {
        throw new ToolError('Nothing to change. Give at least one of add, check, uncheck, remove, uncheck_all.');
      }
      const id = await resolveListId(list_id);
      const updated = await store.update('shoppingLists', id, ({ items }) => {
        const match = (names) => matchItems(items, names, (i) => i.key);
        const [toCheck, toUncheck, toRemove] = [match(check), match(uncheck), match(remove)];
        return {
          items: [
            ...items
              .filter((item) => !toRemove.has(item))
              .map((item) => ({
                ...item,
                checked: toCheck.has(item) || (item.checked && !uncheck_all && !toUncheck.has(item)),
              })),
            ...add.map(quickItem),
          ],
        };
      });
      return { updated: present(updated) };
    }
  );

  tool(
    'update',
    'refresh_shopping_list',
    {
      title: 'Refresh a shopping list',
      description:
        'Rebuilds the list from the current version of its recipes and bases. Keeps ticks and manually added items; items removed by hand come back.',
      input: z.object({ list_id: listIdSchema }),
    },
    async ({ list_id }) => {
      const [id, recipes, bases] = await Promise.all([
        resolveListId(list_id),
        store.all('recipes'),
        store.all('groceryBases'),
      ]);
      const updated = await store.update('shoppingLists', id, (list) => {
        const { items, matchedSources } = rebuildListFromCurrentData(list, recipes, bases);
        if (matchedSources === 0) {
          throw new ToolError('None of the recipes or bases on this list exist any more, so it was left as is.');
        }
        return { items };
      });
      return { updated: present(updated) };
    }
  );

  tool(
    'destroy',
    'delete_shopping_list',
    {
      title: 'Delete a shopping list',
      description: 'Permanently removes a shopping list for the whole family.',
      input: z.object({ list_id: idSchema('Shopping list') }),
    },
    async ({ list_id }) => ({ deleted: (await store.remove('shoppingLists', list_id)).title })
  );
}

function registerBaseTools({ tool, store, member }) {
  const fields = {
    name: z.string().trim().min(1).max(100),
    emoji: z.string().trim().min(1).max(16),
    description: z.string().trim().max(240),
    enabled_by_default: z.boolean().describe('Include it in every new shopping list'),
  };

  tool(
    'read',
    'list_grocery_bases',
    {
      title: 'List grocery bases',
      description: 'Reusable sets of staples (for example weekly basics) with all their items.',
    },
    async () => ({
      bases: (await store.all('groceryBases'))
        .sort((a, b) => Number(b.enabledByDefault) - Number(a.enabledByDefault) || a.name.localeCompare(b.name))
        .map(({ id, emoji, name, description, enabledByDefault, items }) => ({
          id, emoji, name, description, enabledByDefault,
          items: items.map((i) => ({ ...i, aisle: normalizeAisle(i.aisle) })),
        })),
    })
  );

  tool(
    'create',
    'create_grocery_base',
    {
      title: 'Add a grocery base',
      description: 'Creates a reusable set of staples.',
      input: z.object({
        name: fields.name,
        emoji: fields.emoji.default('🧺'),
        description: fields.description.default('Shared family grocery staples'),
        enabled_by_default: fields.enabled_by_default.default(false),
        items: z.array(ingredientSchema).max(100).default([]),
      }),
    },
    async (input) => ({
      created: await store.create('groceryBases', {
        id: `${slugify(input.name)}-${idSuffix()}`,
        name: input.name,
        emoji: input.emoji,
        description: input.description,
        enabledByDefault: input.enabled_by_default,
        items: input.items,
        createdBy: member.uid,
        updatedAt: new Date().toISOString(),
      }),
    })
  );

  tool(
    'update',
    'update_grocery_base',
    {
      title: 'Edit a grocery base',
      description:
        'Changes only what is given. An item in set_items is added, or replaces the item with the same name (use it to change an amount).',
      input: z.object({
        base_id: idSchema('Grocery base'),
        name: fields.name.optional(),
        emoji: fields.emoji.optional(),
        description: fields.description.optional(),
        enabled_by_default: fields.enabled_by_default.optional(),
        set_items: z.array(ingredientSchema).max(100).default([]),
        remove_items: itemNames.default([]),
      }),
    },
    async ({ base_id, set_items, remove_items, ...input }) => ({
      updated: await store.update('groceryBases', base_id, (base) => {
        const removed = matchItems(base.items, remove_items, (i) => i.name);
        const items = base.items.filter((item) => !removed.has(item));
        for (const item of set_items) {
          const index = items.findIndex((i) => i.name.toLowerCase() === item.name.toLowerCase());
          if (index >= 0) items[index] = item;
          else items.push(item);
        }
        return defined({
          name: input.name,
          emoji: input.emoji,
          description: input.description,
          enabledByDefault: input.enabled_by_default,
          items,
        });
      }),
    })
  );

  tool(
    'destroy',
    'delete_grocery_base',
    {
      title: 'Delete a grocery base',
      description: 'Permanently removes a grocery base for the whole family.',
      input: z.object({ base_id: idSchema('Grocery base') }),
    },
    async ({ base_id }) => ({ deleted: (await store.remove('groceryBases', base_id)).name })
  );
}
