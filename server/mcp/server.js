import { McpServer } from '@modelcontextprotocol/server';
import { ToolError, createHubStore } from './hubStore.js';
import { registerRecipeTools } from './tools/recipes.js';
import { registerGroceryTools } from './tools/groceries.js';
import { registerTripTools } from './tools/trips.js';
import { registerSettlementTools } from './tools/settlements.js';

const INSTRUCTIONS = `Family Hub is one family's shared app: recipes, grocery bases (reusable sets of staples), live shopping lists, trip photo albums and trip cost settlements. Everyone in the family sees every change immediately.

- Get IDs from the search_/list_ tools; never guess them.
- Before deleting anything or running sync_from_drive, make sure the user asked for exactly that.
- Write recipe titles, ingredients and steps in the language the existing ones use, and reuse existing ingredient names so shopping lists merge them.
- Files cannot be sent through these tools. For photos, give the user the link from get_upload_link.
- Results contain links to the app; share the relevant one after creating something.`;

const READ = { readOnlyHint: true, openWorldHint: false };
const CREATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const UPDATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const DESTROY = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
const ANNOTATIONS = { read: READ, create: CREATE, update: UPDATE, destroy: DESTROY };

/** Builds the per-request server factory; the signed-in member comes from the verified token. */
export function createServerFactory({ db }) {
  const store = createHubStore(db);

  return ({ authInfo }) => {
    const { member, origin } = authInfo.extra;
    const server = new McpServer(
      { name: 'family-hub', title: 'Family Hub', version: '1.0.0', websiteUrl: origin },
      { instructions: INSTRUCTIONS }
    );

    /**
     * Registers a tool. Handlers return plain data (sent as JSON) or `{ content }`.
     * @param {'read' | 'create' | 'update' | 'destroy'} kind decides the client-facing hints
     */
    const tool = (kind, name, { title, description, input }, handler) =>
      server.registerTool(
        name,
        { title, description, inputSchema: input, annotations: { title, ...ANNOTATIONS[kind] } },
        async (args) => {
          try {
            const result = await handler(args ?? {});
            if (result?.content) return result;
            return { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] };
          } catch (err) {
            const expected = err instanceof ToolError;
            if (!expected) console.error(`mcp tool ${name} failed:`, err);
            const text = expected ? err.message : 'Family Hub had an internal problem. Try again shortly.';
            return { isError: true, content: [{ type: 'text', text }] };
          }
        }
      );

    const link = (params) => `${origin}/?${new URLSearchParams(params)}`;
    const ctx = { tool, store, member, link };
    registerRecipeTools(ctx);
    registerGroceryTools(ctx);
    registerTripTools(ctx);
    registerSettlementTools(ctx);
    return server;
  };
}
