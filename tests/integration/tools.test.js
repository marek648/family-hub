import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { GoogleAuthProvider, connectAuthEmulator, getAuth, signInWithCredential } from 'firebase/auth';
import { connectFirestoreEmulator, doc, getDoc, getFirestore, updateDoc } from 'firebase/firestore';
import config from '../../firebase-applet-config.json' with { type: 'json' };
import { bearer, connect, googleSignIn, startApp } from '../support/harness.js';

let app;
let editor; // MCP session on the 2026-07-28 protocol
let viewer; // MCP session on the 2025 protocol, read-only in Drive
let web; // the browser's Firestore client, subject to firestore.rules
let webApp;

before(async () => {
  app = await startApp({ 'ed@tools.test': 'writer', 'vi@tools.test': 'reader' });
  const [ed, vi] = await Promise.all([googleSignIn('ed@tools.test'), googleSignIn('vi@tools.test')]);
  [editor, viewer] = await Promise.all([connect(app, ed.idToken), connect(app, vi.idToken, 'legacy')]);
  await fetch(`${app.url}/api/auth/verify-drive-access`, { method: 'POST', headers: bearer(vi.idToken) });
  webApp = initializeApp(config);
  const auth = getAuth(webApp);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  web = getFirestore(webApp, config.firestoreDatabaseId);
  connectFirestoreEmulator(web, '127.0.0.1', 8085);
  await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: 'google-vi@tools.test', email: 'vi@tools.test', email_verified: true })));
});
after(async () => {
  await Promise.all([editor?.client.close(), viewer?.client.close(), webApp && deleteApp(webApp)]);
  app.stop();
});

/** The web app, signed in as somebody else, must be able to keep editing what MCP wrote. */
async function webCanEdit(path) {
  const ref = doc(web, path);
  assert.ok((await getDoc(ref)).exists(), path);
  await updateDoc(ref, { updatedAt: new Date().toISOString() });
}

const rice = { name: 'Rice', amount: 100, unit: 'g', aisle: 'Pasta, Rice & Dry Goods' };
const newRecipe = (over = {}) => ({
  title: 'Rajčinová polievka', category: 'Lunch', prep_time: '20 min', servings: 2, health_rating: 4,
  ingredients: [rice, { name: 'Rajčiny', amount: 3, unit: 'pcs', aisle: 'Vegetables' }], steps: ['Var.'], ...over,
});

test('both protocol generations list the same annotated tools', async () => {
  const [modern, legacy] = await Promise.all([editor.client.listTools(), viewer.client.listTools()]);
  assert.deepEqual(modern.tools.map((t) => t.name).sort(), legacy.tools.map((t) => t.name).sort());
  assert.equal(modern.tools.length, 26);
  for (const t of modern.tools) {
    assert.ok(t.title && t.description, t.name);
    assert.equal(t.annotations.readOnlyHint, /^(search|get|list|view)_/.test(t.name), t.name);
    assert.equal(Boolean(t.annotations.destructiveHint), /^(delete|sync)_/.test(t.name), t.name);
  }
  assert.match(editor.client.getInstructions(), /Family Hub/);
});

test('recipes: create, search, edit, delete', async () => {
  const { created, url } = await editor.call('create_recipe', newRecipe());
  assert.match(created.healthNote, /^Clean-ish/);
  assert.equal(new URL(url).searchParams.get('recipe'), created.id);
  await webCanEdit(`recipes/${created.id}`);

  const ids = async (args) => (await viewer.call('search_recipes', args)).recipes.map((r) => r.id);
  assert.ok((await ids({ query: 'rajciny' })).includes(created.id), 'accent-insensitive ingredient search');
  assert.ok(!(await ids({ query: 'rajciny', category: 'Dinner' })).includes(created.id));
  assert.ok(!(await ids({ max_prep_minutes: 10 })).includes(created.id));

  const { updated } = await viewer.call('update_recipe', { recipe_id: created.id, health_rating: 1, title: 'Soup' });
  assert.deepEqual([updated.title, updated.servings, updated.createdBy], ['Soup', 2, created.createdBy]);
  assert.match(updated.healthNote, /^Total suicide/);
  await editor.call('update_recipe', { recipe_id: created.id, health_note: 'Mine' });
  const kept = await editor.call('update_recipe', { recipe_id: created.id, health_rating: 5 });
  assert.equal(kept.updated.healthNote, 'Mine');

  await editor.call('delete_recipe', { recipe_id: created.id });
  await editor.fails('get_recipe', { recipe_id: created.id }, /No recipe with ID/);
  await editor.fails('delete_recipe', { recipe_id: created.id }, /No recipe with ID/);
  await editor.fails('create_recipe', newRecipe({ servings: 0 }), /servings/);
  await editor.fails('get_recipe', { recipe_id: 'a/b' }, /not a valid/);
});

test('bases and shopping lists: the whole weekly shop', async () => {
  const { created: recipe } = await editor.call('create_recipe', newRecipe({ title: 'List Curry' }));
  const { created: base } = await editor.call('create_grocery_base', { name: 'Základ', items: [{ ...rice, amount: 1, unit: 'kg' }], enabled_by_default: true });
  await webCanEdit(`groceryBases/${base.id}`);

  const { created: list } = await editor.call('create_shopping_list', {
    recipes: [{ recipe_id: recipe.id, servings: 4 }],
    extra_items: [{ name: 'Batteries', aisle: 'Hygiene & Household' }],
  });
  await webCanEdit(`shoppingLists/${list.id}`);
  const flat = (l) => Object.fromEntries(l.aisles.flatMap((a) => a.items).map((i) => [i.name, i]));
  assert.equal(flat(list).Rice.amount, '1200 g', 'recipe scaled and merged with the default base');
  assert.equal(list.bought, '0/3');

  // No list_id: the most recent list. Accents are optional.
  const { updated } = await viewer.call('update_shopping_list', { check: ['rice', 'rajciny'], add: [{ name: 'Milk', amount: 2, unit: 'l', aisle: 'Dairy & Eggs' }] });
  assert.deepEqual([updated.id, updated.bought, flat(updated).Milk.amount], [list.id, '2/4', '2 l']);
  await editor.fails('update_shopping_list', { list_id: list.id, remove: ['Rice'], check: ['Unicorn'] }, /Not found: Unicorn/);
  await editor.fails('update_shopping_list', { list_id: list.id }, /Nothing to change/);

  const { updated: editedBase } = await editor.call('update_grocery_base', { base_id: base.id, name: 'Basics', set_items: [{ ...rice, amount: 2, unit: 'kg' }, { name: 'Salt', amount: 1, aisle: 'Spices & Oils' }] });
  assert.deepEqual(editedBase.items.map((i) => [i.name, i.amount]), [['Rice', 2], ['Salt', 1]]);
  await editor.call('update_grocery_base', { base_id: base.id, name: 'Základ', remove_items: ['salt'] });

  const { updated: refreshed } = await editor.call('refresh_shopping_list', { list_id: list.id });
  assert.equal(flat(refreshed).Rice.amount, '2200 g');
  assert.equal(flat(refreshed).Rice.checked, true, 'ticks survive a refresh');
  assert.ok(flat(refreshed).Batteries && flat(refreshed).Milk, 'manual items survive a refresh');

  const { updated: reset } = await editor.call('update_shopping_list', { list_id: list.id, uncheck_all: true, check: ['Milk'], remove: ['Batteries'] });
  assert.equal(reset.bought, '1/3');
  assert.deepEqual((await viewer.call('get_shopping_list', { list_id: list.id })).aisles, reset.aisles);

  await editor.call('delete_grocery_base', { base_id: base.id });
  await editor.fails('create_shopping_list', { base_ids: [] }, /would be empty/);
  await editor.call('delete_shopping_list', { list_id: list.id });
  assert.ok(!(await editor.call('list_shopping_lists')).lists.some((l) => l.id === list.id));
  await editor.call('delete_recipe', { recipe_id: recipe.id });
});

test('simultaneous edits of one list are all kept', async () => {
  const { created: list } = await editor.call('create_shopping_list', { base_ids: [], extra_items: [{ name: 'Start', aisle: 'Bakery' }] });
  await Promise.all([1, 2, 3, 4, 5].map((n) => (n % 2 ? editor : viewer).call('update_shopping_list', { list_id: list.id, add: [{ name: `Item ${n}`, aisle: 'Bakery' }] })));
  assert.equal((await editor.call('get_shopping_list', { list_id: list.id })).bought, '0/6');
  await editor.call('delete_shopping_list', { list_id: list.id });
});

test('settlements: create, pay, delete', async () => {
  const input = {
    trip_name: 'Solden', participants: [{ name: 'Tatino', shares: 2 }, { name: 'Marek' }],
    expenses: [{ item: 'Hotel', total: 300, paid_by: 'marek' }],
  };
  await editor.fails('create_settlement', { ...input, expenses: [{ item: 'X', total: 1, paid_by: 'Nobody' }] }, /"Nobody" paid for "X" but is not a participant/);
  await editor.fails('create_settlement', { ...input, participants: [{ name: 'Marek' }, { name: 'marek' }] }, /unique/);
  const { created } = await editor.call('create_settlement', input);
  assert.deepEqual(created.transfers.map((t) => [t.from, t.to, t.amount]), [['Tatino', 'Marek', 200]]);
  await webCanEdit(`settlements/${created.id}`);

  const summary = async () => (await viewer.call('list_settlements')).settlements.find((s) => s.id === created.id);
  assert.deepEqual([(await summary()).settled, (await summary()).unpaid.length], [false, 1]);
  await viewer.call('set_transfer_paid', { settlement_id: created.id, transfer_id: 't1' });
  assert.equal((await summary()).settled, true);
  await editor.fails('set_transfer_paid', { settlement_id: created.id, transfer_id: 't9' }, /No transfer "t9"/);
  assert.equal((await editor.call('get_settlement', { settlement_id: created.id })).expenses[0].paidBy, 'Marek');
  await editor.call('delete_settlement', { settlement_id: created.id });
  await editor.fails('get_settlement', { settlement_id: created.id }, /No settlement/);
});

test('trips: list, browse, create, upload links', async () => {
  const { trips } = await viewer.call('list_trips');
  assert.deepEqual(trips.map((t) => t.season), ['winter', 'winter', 'winter', 'summer'], 'all result pages are read');
  const files = await viewer.call('list_trip_files', { trip_id: 'trip-solden', limit: 3 });
  assert.deepEqual([files.total, files.files.length, files.nextOffset], [4, 3, 3]);
  for (const id of ['sec-recipes', 'photo-1', 'missing-id']) await viewer.fails('list_trip_files', { trip_id: id }, /No trip with ID/);

  await viewer.fails('create_trip', { season: 'winter', name: 'Nope' }, /view access/);
  await editor.fails('create_trip', { season: 'winter', name: 'solden - 11-2025' }, /already exists/);
  const { created } = await editor.call('create_trip', { season: 'summer', name: 'Crete - 07-2027' });
  assert.equal(app.drive().files.find((f) => f.id === created.id).parents[0], 'sec-summer');

  const link = new URL((await editor.call('get_upload_link', { trip_id: 'trip-egypt' })).url);
  assert.equal(link.search, '?tab=summer&trip=trip-egypt');
  await editor.fails('get_upload_link', {}, /either trip_id or recipe_id/);
});

test('the web album lists every file, not just the first page', async () => {
  const { idToken } = await googleSignIn('ed@tools.test');
  const res = await fetch(`${app.url}/api/drive/list?folderId=trip-solden`, { headers: bearer(idToken) });
  assert.equal((await res.json()).files.length, 4);
});

test('photos: previews for any format, never from outside the hub or to another host', async () => {
  for (const id of ['photo-1', 'photo-2']) {
    const result = await viewer.callRaw('view_photo', { file_id: id });
    assert.equal(result.content[0].type, 'image', id);
    assert.match(result.content[0].mimeType, /^image\//);
  }
  await viewer.fails('view_photo', { file_id: 'outside-photo' }, /No file with ID/);
  await viewer.fails('view_photo', { file_id: 'movie-1' }, /not a picture/);
  await viewer.fails('view_photo', { file_id: 'evil-thumb' }, /No preview/);
});

test('sync from Drive imports, reports bad records and keeps paid marks', async () => {
  const result = await editor.call('sync_from_drive', { what: 'recipes' });
  assert.deepEqual([result.recipes.imported, result.recipes.skipped.length, result.groceryBases.imported], [1, 1, 1]);
  assert.equal((await editor.call('get_recipe', { recipe_id: 'drive-curry' })).driveImageId, 'curry-image');
  await webCanEdit('recipes/drive-curry');

  await editor.call('sync_from_drive', { what: 'settlements' });
  await editor.call('set_transfer_paid', { settlement_id: 'skiwelt', transfer_id: 't1' });
  await editor.call('sync_from_drive', { what: 'settlements' });
  assert.equal((await editor.call('get_settlement', { settlement_id: 'skiwelt' })).transfers[0].paid, true);
  await webCanEdit('settlements/skiwelt');
});
