import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settlementFromDrive } from '../../shared/driveImport.js';
import { buildSettlement } from '../../shared/settlements.js';
import { buildShoppingListContent, groupItemsByAisle, rebuildListFromCurrentData } from '../../shared/shoppingList.js';
import { isAllowedRedirectUri, redirectUriMatches } from '../../server/mcp/oauth.js';

const recipe = {
  title: 'Curry', emoji: '🍛', servings: 2,
  ingredients: [
    { name: 'Rice', amount: 150, unit: 'g', aisle: 'Pasta, Rice & Dry Goods' },
    { name: 'Onion', amount: 1, unit: 'pc', aisle: 'Vegetables' },
  ],
};
const base = {
  name: 'Basics', emoji: '🧺',
  items: [
    { name: 'rice', amount: 1, unit: 'kg', aisle: 'Pasta, Rice & Dry Goods' },
    { name: 'Gadget', amount: 1, unit: 'pcs', aisle: 'Garden' },
  ],
};

test('shopping list scales recipes, merges units and groups by aisle', () => {
  const { sources, items } = buildShoppingListContent([{ recipe, servings: 3 }], [base]);
  assert.deepEqual(sources, ['🍛 Curry (3p)', '🧺 Basics']);
  const rice = items.find((i) => i.key === 'rice');
  assert.deepEqual([rice.amount, rice.unit, rice.sources], [1225, 'g', ['Curry', 'Basics']]);
  assert.equal(items.find((i) => i.key === 'onion').amount, 2); // 1.5 rounded up to whole pieces
  assert.deepEqual(groupItemsByAisle(items).map((g) => g.aisle), ['Vegetables', 'Pasta, Rice & Dry Goods', 'Other']);
});

test('a built list can be rebuilt from its own source labels', () => {
  const content = buildShoppingListContent([{ recipe, servings: 3 }], [base]);
  content.items[0].checked = true;
  const { items, matchedSources } = rebuildListFromCurrentData(content, [recipe], [base]);
  assert.equal(matchedSources, 2);
  assert.deepEqual(items, content.items);
});

test('settlement splits by shares with the fewest transfers', () => {
  const s = buildSettlement({
    tripName: 'Ski', createdBy: 'u',
    people: [{ name: 'Parents', shares: 2 }, { name: 'Marek', shares: 1 }, { name: 'Matej', shares: 1 }],
    expenses: [{ item: 'Hotel', total: 400, paidBy: 'marek' }, { item: 'Fuel', total: 100, paidBy: 'Matej' }],
  });
  assert.equal(s.totalCost, 500);
  assert.deepEqual(s.participants.map((p) => p.balance), [-250, 275, -25]);
  assert.deepEqual(s.transfers.map((t) => [t.from, t.to, t.amount]), [['Parents', 'Marek', 250], ['Matej', 'Marek', 25]]);
});

test('importing a settlement keeps paid marks and creator', () => {
  const existing = { createdBy: 'first', transfers: [{ id: 't1', paid: true }] };
  const raw = { id: 's', tripName: 'Ski', transfers: [{ id: 't1', paid: false }, { id: 't2' }] };
  const s = settlementFromDrive(raw, { existing, member: { uid: 'second' }, now: 'now' });
  assert.deepEqual([s.createdBy, ...s.transfers.map((t) => t.paid)], ['first', true, false]);
});

test('redirect URIs: https, loopback and app schemes only', () => {
  for (const ok of ['https://claude.ai/api/mcp/auth_callback', 'http://localhost:1/cb', 'http://127.0.0.1/cb', 'http://[::1]:9/cb', 'cursor://anysphere/callback']) {
    assert.ok(isAllowedRedirectUri(ok), ok);
  }
  for (const bad of ['http://evil.example/cb', 'javascript:alert(1)', 'javascript://x/%0aalert(1)', 'data:text/html,x', 'file:///etc', 'https://a/#x', 'https://u:p@a/', 'nope', 5]) {
    assert.ok(!isAllowedRedirectUri(bad), String(bad));
  }
  assert.ok(redirectUriMatches('http://localhost:5000/cb', 'http://localhost/cb'));
  assert.ok(!redirectUriMatches('http://localhost:5000/other', 'http://localhost/cb'));
  assert.ok(!redirectUriMatches('http://127.0.0.1:5000/cb', 'http://localhost/cb'));
  assert.ok(!redirectUriMatches('https://claude.ai:444/cb', 'https://claude.ai/cb'));
});
