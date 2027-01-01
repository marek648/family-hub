import * as z from 'zod';

// The Admin SDK bypasses firestore.rules, so these schemas repeat the rules' document checks.
// Keep both in sync: a document the rules reject could no longer be edited from the web app.

const required = (max) => z.string().min(1).max(max);
const optional = (max) => z.string().max(max).optional();
const list = (max) => z.array(z.any()).max(max);

const SCHEMAS = {
  recipes: z.strictObject({
    id: required(120),
    title: required(140),
    emoji: optional(16),
    image: optional(300),
    driveImageId: optional(128),
    category: required(40),
    prepTime: required(40),
    servings: z.number().min(1).max(50),
    healthRating: z.number().min(1).max(5),
    healthNote: optional(240),
    description: optional(400),
    ingredients: list(60),
    steps: list(40),
    createdBy: required(128),
    createdByName: optional(120),
    createdAt: optional(64),
    updatedAt: required(64),
  }),
  groceryBases: z.strictObject({
    id: required(120),
    name: required(100),
    emoji: optional(16),
    description: optional(240),
    enabledByDefault: z.boolean(),
    items: list(100),
    createdBy: required(128),
    updatedAt: required(64),
  }),
  shoppingLists: z.strictObject({
    id: required(120),
    title: required(120),
    sources: list(40),
    items: list(200),
    createdBy: required(128),
    createdByName: optional(120),
    createdAt: required(64),
    updatedAt: required(64),
  }),
  settlements: z.strictObject({
    id: required(120),
    tripName: required(120),
    date: z.string().max(40),
    currency: required(10),
    totalCost: z.number().min(0).max(1_000_000),
    notes: optional(1000),
    participants: list(30),
    transfers: list(60),
    expenses: list(150),
    createdBy: required(128),
    updatedAt: required(64),
  }),
};

const LABELS = {
  recipes: 'recipe',
  groceryBases: 'grocery base',
  shoppingLists: 'shopping list',
  settlements: 'settlement',
};

/** An error whose message is meant for the assistant. Anything else is logged and hidden. */
export class ToolError extends Error {}

export function createHubStore(db) {
  function ref(collection, id) {
    if (!id || id.includes('/') || id === '.' || id === '..' || id.length > 120) {
      throw new ToolError(`"${id}" is not a valid ${LABELS[collection]} ID.`);
    }
    return db.collection(collection).doc(id);
  }

  function validate(collection, doc) {
    const result = SCHEMAS[collection].safeParse(doc);
    if (!result.success) {
      const issue = result.error.issues[0];
      throw new ToolError(
        `Cannot save ${LABELS[collection]}: ${issue.path.join('.') || 'document'} — ${issue.message}`
      );
    }
    return doc;
  }

  const notFound = (collection, id) =>
    new ToolError(`No ${LABELS[collection]} with ID "${id}". List them to get a valid ID.`);

  return {
    async all(collection) {
      const snap = await db.collection(collection).get();
      return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
    },

    async get(collection, id) {
      const snap = await ref(collection, id).get();
      if (!snap.exists) throw notFound(collection, id);
      return { ...snap.data(), id: snap.id };
    },

    async create(collection, doc) {
      validate(collection, doc);
      await ref(collection, doc.id).create(doc);
      return doc;
    },

    /**
     * Atomic read-modify-write, so edits from several phones and assistants do not overwrite each
     * other. `change` returns the new fields; id and creator fields cannot change.
     */
    async update(collection, id, change) {
      const docRef = ref(collection, id);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        if (!snap.exists) throw notFound(collection, id);
        const current = { ...snap.data(), id: snap.id };
        const fields = { ...change(current), updatedAt: new Date().toISOString() };
        const next = validate(collection, { ...current, ...fields });
        tx.update(docRef, fields);
        return next;
      });
    },

    /** Create-or-merge used by the Drive import. `build` gets the existing document or null. */
    async upsert(collection, id, build) {
      const docRef = ref(collection, id);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        const existing = snap.exists ? snap.data() : null;
        const doc = build(existing);
        validate(collection, { ...existing, ...doc });
        tx.set(docRef, doc, { merge: true });
        return doc;
      });
    },

    async remove(collection, id) {
      const docRef = ref(collection, id);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(docRef);
        if (!snap.exists) throw notFound(collection, id);
        tx.delete(docRef);
        return { ...snap.data(), id: snap.id };
      });
    },
  };
}
