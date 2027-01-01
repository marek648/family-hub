import * as z from 'zod';
import { RECIPE_CATEGORIES } from '../../../shared/config.js';
import { HEALTH_NOTES, slugify } from '../../../shared/recipes.js';
import { defined, fold, idSchema, idSuffix, ingredientSchema } from './common.js';

const fields = {
  title: z.string().trim().min(1).max(140),
  emoji: z.string().trim().min(1).max(16),
  category: z.enum(RECIPE_CATEGORIES),
  prep_time: z.string().trim().min(1).max(40).describe('For example "25 min"'),
  servings: z.int().min(1).max(50).describe('Servings the ingredient amounts are for'),
  health_rating: z.int().min(1).max(5).describe('1 = very unhealthy, 5 = very healthy'),
  health_note: z.string().trim().max(240).describe('Short witty verdict, style: "Label — remark."'),
  description: z.string().trim().max(400),
  ingredients: z.array(ingredientSchema).min(1).max(60),
  steps: z.array(z.string().trim().min(1).max(2000)).min(1).max(40),
};

const prepMinutes = (recipe) => Number(/\d+/.exec(recipe.prepTime || '')?.[0] ?? 999);

export function registerRecipeTools({ tool, store, member, link }) {
  const url = (id) => link({ tab: 'recipes', recipe: id });

  tool(
    'read',
    'search_recipes',
    {
      title: 'Search recipes',
      description:
        'Finds recipes by text (title, description, ingredient), category, healthiness or prep time. Without filters it lists all of them. Use get_recipe for ingredients and steps.',
      input: z.object({
        query: z.string().max(100).optional(),
        category: fields.category.optional(),
        min_health_rating: z.int().min(1).max(5).optional(),
        max_prep_minutes: z.int().positive().optional(),
        sort_by: z.enum(['title', 'healthiest', 'fastest']).default('title'),
      }),
    },
    async ({ query, category, min_health_rating = 0, max_prep_minutes = Infinity, sort_by }) => {
      const q = fold(query);
      const found = (await store.all('recipes')).filter(
        (r) =>
          (!category || r.category === category) &&
          (r.healthRating || 0) >= min_health_rating &&
          prepMinutes(r) <= max_prep_minutes &&
          (!q || [r.title, r.description, ...r.ingredients.map((i) => i.name)].some((t) => fold(t).includes(q)))
      );
      found.sort((a, b) => a.title.localeCompare(b.title));
      if (sort_by === 'healthiest') found.sort((a, b) => b.healthRating - a.healthRating);
      if (sort_by === 'fastest') found.sort((a, b) => prepMinutes(a) - prepMinutes(b));
      return {
        count: found.length,
        recipes: found.map(({ id, emoji, title, category: cat, prepTime, servings, healthRating, description }) => ({
          id, emoji, title, category: cat, prepTime, servings, healthRating, description,
        })),
      };
    }
  );

  tool(
    'read',
    'get_recipe',
    {
      title: 'Read a recipe',
      description: 'Full recipe with ingredients and steps. driveImageId can be passed to view_photo.',
      input: z.object({ recipe_id: idSchema('Recipe') }),
    },
    async ({ recipe_id }) => ({ ...(await store.get('recipes', recipe_id)), url: url(recipe_id) })
  );

  tool(
    'create',
    'create_recipe',
    {
      title: 'Add a recipe',
      description: 'Adds a recipe to the family collection. To add a photo afterwards, use get_upload_link.',
      input: z.object({
        ...fields,
        emoji: fields.emoji.default('🍲'),
        health_note: fields.health_note.optional(),
        description: fields.description.default('Family recipe'),
      }),
    },
    async (input) => {
      const now = new Date().toISOString();
      const recipe = await store.create('recipes', {
        id: `${slugify(input.title)}-${idSuffix()}`,
        title: input.title,
        emoji: input.emoji,
        category: input.category,
        prepTime: input.prep_time,
        servings: input.servings,
        healthRating: input.health_rating,
        healthNote: input.health_note || HEALTH_NOTES[input.health_rating],
        description: input.description,
        ingredients: input.ingredients,
        steps: input.steps,
        createdBy: member.uid,
        createdByName: member.displayName,
        createdAt: now,
        updatedAt: now,
      });
      return { created: recipe, url: url(recipe.id) };
    }
  );

  tool(
    'update',
    'update_recipe',
    {
      title: 'Edit a recipe',
      description:
        'Changes only the given fields. ingredients and steps replace the whole list, so read the recipe first and send the complete new list.',
      input: z.object({
        recipe_id: idSchema('Recipe'),
        ...Object.fromEntries(Object.entries(fields).map(([key, schema]) => [key, schema.optional()])),
      }),
    },
    async ({ recipe_id, ...input }) => {
      const updated = await store.update('recipes', recipe_id, (current) => {
        const changes = defined({
          title: input.title,
          emoji: input.emoji,
          category: input.category,
          prepTime: input.prep_time,
          servings: input.servings,
          healthRating: input.health_rating,
          healthNote: input.health_note,
          description: input.description,
          ingredients: input.ingredients,
          steps: input.steps,
        });
        // A stock verdict follows the rating; a hand-written one stays.
        const hasStockNote = !current.healthNote || current.healthNote === HEALTH_NOTES[current.healthRating];
        if (input.health_rating && input.health_note === undefined && hasStockNote) {
          changes.healthNote = HEALTH_NOTES[input.health_rating];
        }
        return changes;
      });
      return { updated, url: url(recipe_id) };
    }
  );

  tool(
    'destroy',
    'delete_recipe',
    {
      title: 'Delete a recipe',
      description: 'Permanently removes a recipe for the whole family.',
      input: z.object({ recipe_id: idSchema('Recipe') }),
    },
    async ({ recipe_id }) => ({ deleted: (await store.remove('recipes', recipe_id)).title })
  );
}
