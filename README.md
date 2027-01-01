# Family Hub 🏡

Private family web hub for **Recipes & Shared Grocery Lists**, **Winter Trips**, **Summer Trips**, and **Settlements & Balances**, synced with a shared Google Drive folder (`family-hub`).

## How Access Control Works
- No private recipes, photos, or trip balances are committed to this repository.
- Visitors must sign in with Google and grant Google Drive access.
- The backend verifies live membership on the shared `family-hub` Google Drive folder before unlocking app data.
- To invite or remove someone, simply share or unshare the `family-hub` folder in Google Drive.

## Sections
1. **Recipes & Shop**: Browse/search recipes, scale servings, add/delete recipes, manage grocery bases, and collaborate on live shared grocery lists.
2. **Winter Trips**: Automatically synced with `family-hub/Winter Trips/` (`Kitzbuhel - 12-2024`, `Solden - 11-2025`, `Ischgl - 11-2026`, `SkiWelt - 12-2026`, and any new folders).
3. **Summer Trips**: Automatically synced with `family-hub/Summer Trips/` (`Egypt`, `Turkey`, and any new folders).
4. **Settlements & Balances**: Track trip expenses, fair shares, minimal settlement transfers, and paid status (starting with `SkiWelt - 12-2026`).

## AI Assistants (MCP)
Family Hub is also a remote [MCP](https://modelcontextprotocol.io) server at `https://<your-domain>/mcp`, so Claude, Codex, Antigravity and other assistants can do what the app does.

**Connect**
- Until someone has connected an assistant, the app shows them a **Connect your AI** banner and a pulsing robot icon. Its button opens Claude with the connector already filled in; they confirm it there and press **Allow access**.
- Claude Code: `claude mcp add --transport http family-hub https://<your-domain>/mcp`, then `/mcp` to sign in.
- Codex: `codex mcp add family-hub --url https://<your-domain>/mcp`. The browser opens for sign-in.
- Antigravity: `agy mcp add family-hub https://<your-domain>/mcp`, then **Authenticate** in MCP Servers (or `/mcp` in the terminal) and paste back the code.
- Other assistants: add the `/mcp` address as a remote MCP server.

The robot icon leads to `/connect`, with these steps and the list of connected assistants (with a Disconnect button).

**Tools**

| Area | Tools |
| --- | --- |
| Recipes | `search_recipes` `get_recipe` `create_recipe` `update_recipe` `delete_recipe` |
| Grocery bases | `list_grocery_bases` `create_grocery_base` `update_grocery_base` `delete_grocery_base` |
| Shopping lists | `list_shopping_lists` `get_shopping_list` `create_shopping_list` `update_shopping_list` `refresh_shopping_list` `delete_shopping_list` |
| Trips | `list_trips` `list_trip_files` `view_photo` `create_trip` `get_upload_link` |
| Settlements | `list_settlements` `get_settlement` `create_settlement` `set_transfer_paid` `delete_settlement` |
| Drive | `sync_from_drive` |

Photo files cannot travel through MCP; `get_upload_link` returns a link that opens the right album or recipe for uploading.

**Access.** People sign in with Google on the consent page (OAuth 2.1 with PKCE). Every call re-checks membership of the shared Drive folder, so unsharing it cuts assistants off within a minute. Tokens are stored hashed in Firestore (`mcp*` collections, closed to browsers by `firestore.rules`).

**Deployment.** Nothing to configure: no new secrets, rules or indexes. Set `PUBLIC_BASE_URL` only if a proxy in front of Cloud Run changes the `Host` header.

**Code.** `server/mcp/` is the server; `shared/` holds the logic the web app and the server both use. `server/mcp/hubStore.js` repeats the checks of `firestore.rules`, so change them together.

## Development
```bash
npm install
npm run build
npm start

npm run typecheck
npm test                  # unit tests
npm run test:integration  # real server + Firebase emulators (Java 21+), fake Google Drive
```
