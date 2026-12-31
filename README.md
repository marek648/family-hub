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

## Development
```bash
npm install
npm run build
npm start
```
