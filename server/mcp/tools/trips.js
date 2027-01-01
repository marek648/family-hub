import * as z from 'zod';
import { DRIVE_CONFIG } from '../../../shared/config.js';
import { groceryBaseFromDrive, recipeFromDrive, settlementFromDrive } from '../../../shared/driveImport.js';
import {
  FOLDER_MIME,
  ROOT_DRIVE_FOLDER_ID,
  createDriveFolder,
  downloadDriveFile,
  downloadDriveThumbnail,
  getDriveFile,
  isInsideHub,
  isSafeDriveId,
  listDriveChildren,
} from '../../drive.js';
import { ToolError } from '../hubStore.js';
import { idSchema } from './common.js';

const SEASONS = { winter: DRIVE_CONFIG.folders.winterTrips, summer: DRIVE_CONFIG.folders.summerTrips };
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

const seasonSchema = z.enum(['winter', 'summer']);
const driveIdSchema = (what) => z.string().refine(isSafeDriveId, 'is not a valid ID').describe(`${what} ID`);

export function registerTripTools({ tool, store, member, link }) {
  async function findSection(name) {
    const sections = await listDriveChildren(ROOT_DRIVE_FOLDER_ID, { onlyFolders: true });
    const section = sections.find((f) => f.name.toLowerCase() === name.toLowerCase());
    if (!section) throw new ToolError(`The Drive folder "family-hub/${name}" does not exist.`);
    return section;
  }

  /** The trip folder and its season; rejects any other Drive ID. */
  async function getTrip(tripId) {
    const folder = await getDriveFile(tripId);
    if (folder && !folder.trashed && folder.mimeType === FOLDER_MIME) {
      const parent = folder.parents?.[0] ? await getDriveFile(folder.parents[0]) : null;
      const season = Object.keys(SEASONS).find((s) => SEASONS[s].toLowerCase() === parent?.name?.toLowerCase());
      if (season && parent.parents?.[0] === ROOT_DRIVE_FOLDER_ID) return { ...folder, season };
    }
    throw new ToolError(`No trip with ID "${tripId}". Use list_trips to get a valid ID.`);
  }

  const tripUrl = (season, id) => link({ tab: season, trip: id });

  tool(
    'read',
    'list_trips',
    {
      title: 'List trips',
      description: 'Trip photo albums; each one is a folder in the shared Google Drive.',
      input: z.object({ season: seasonSchema.optional() }),
    },
    async ({ season }) => {
      const seasons = season ? [season] : Object.keys(SEASONS);
      const groups = await Promise.all(
        seasons.map(async (s) => {
          const folders = await listDriveChildren((await findSection(SEASONS[s])).id, { onlyFolders: true });
          return folders.map((f) => ({ id: f.id, name: f.name, season: s, url: tripUrl(s, f.id), driveUrl: f.webViewLink }));
        })
      );
      return { trips: groups.flat() };
    }
  );

  tool(
    'read',
    'list_trip_files',
    {
      title: 'List files of a trip',
      description: 'Photos and other files in a trip album. Use view_photo to look at a picture.',
      input: z.object({
        trip_id: driveIdSchema('Trip'),
        offset: z.int().min(0).default(0),
        limit: z.int().min(1).max(200).default(100),
      }),
    },
    async ({ trip_id, offset, limit }) => {
      const trip = await getTrip(trip_id);
      const files = (await listDriveChildren(trip.id)).filter((f) => f.mimeType !== FOLDER_MIME);
      return {
        trip: trip.name,
        url: tripUrl(trip.season, trip.id),
        total: files.length,
        files: files.slice(offset, offset + limit).map((f) => ({
          id: f.id, name: f.name, type: f.mimeType, modified: f.modifiedTime, driveUrl: f.webViewLink,
        })),
        ...(offset + limit < files.length ? { nextOffset: offset + limit } : {}),
      };
    }
  );

  tool(
    'create',
    'create_trip',
    {
      title: 'Create a trip',
      description: 'Creates an empty trip album (a shared Drive folder).',
      input: z.object({
        season: seasonSchema,
        name: z.string().trim().min(1).max(140).describe('"Place - MM-YYYY", for example "Solden - 11-2025"'),
      }),
    },
    async ({ season, name }) => {
      if (member.driveRole !== 'editor') {
        throw new ToolError('You only have view access to the family-hub Drive folder. Ask its owner for editor access.');
      }
      const section = await findSection(SEASONS[season]);
      const existing = await listDriveChildren(section.id, { onlyFolders: true });
      const duplicate = existing.find((f) => f.name.toLowerCase() === name.toLowerCase());
      if (duplicate) throw new ToolError(`Trip "${duplicate.name}" already exists (ID ${duplicate.id}).`);
      const folder = await createDriveFolder(section.id, name);
      return { created: { id: folder.id, name: folder.name, season, url: tripUrl(season, folder.id) } };
    }
  );

  tool(
    'read',
    'view_photo',
    {
      title: 'View a photo',
      description: 'Shows a trip photo or a recipe photo (driveImageId), scaled down.',
      input: z.object({ file_id: driveIdSchema('Drive file') }),
    },
    async ({ file_id }) => {
      const file = await getDriveFile(file_id);
      if (!file || file.trashed || !(await isInsideHub(file))) {
        throw new ToolError(`No file with ID "${file_id}" in family-hub.`);
      }
      if (!file.mimeType.startsWith('image/')) {
        throw new ToolError(`"${file.name}" is not a picture (${file.mimeType}). Open it in Drive: ${file.webViewLink}`);
      }
      let res = await downloadDriveThumbnail(file.thumbnailLink);
      if (!res && IMAGE_TYPES.has(file.mimeType) && Number(file.size) <= MAX_IMAGE_BYTES) {
        res = await downloadDriveFile(file.id);
      }
      if (!res) {
        throw new ToolError(`No preview is available for "${file.name}". Open it in Drive: ${file.webViewLink}`);
      }
      const mimeType = (res.headers.get('content-type') || file.mimeType).split(';')[0];
      const data = Buffer.from(await res.arrayBuffer()).toString('base64');
      return {
        content: [
          { type: 'image', data, mimeType },
          { type: 'text', text: `${file.name} — ${file.webViewLink}` },
        ],
      };
    }
  );

  tool(
    'read',
    'get_upload_link',
    {
      title: 'Get an upload link',
      description:
        'Link where the user can add photos to a trip, or set the photo of a recipe. Give exactly one ID. Uploading happens in the app because it needs the files from the user\'s device.',
      input: z.object({
        trip_id: driveIdSchema('Trip').optional(),
        recipe_id: idSchema('Recipe').optional(),
      }),
    },
    async ({ trip_id, recipe_id }) => {
      if (Boolean(trip_id) === Boolean(recipe_id)) throw new ToolError('Give either trip_id or recipe_id.');
      if (trip_id) {
        const trip = await getTrip(trip_id);
        return { url: tripUrl(trip.season, trip.id), howTo: `Open the link and tap "Upload Photos" to add to ${trip.name}.` };
      }
      const recipe = await store.get('recipes', recipe_id);
      return {
        url: link({ tab: 'recipes', recipe: recipe.id, edit: '1' }),
        howTo: `Open the link, choose a photo for ${recipe.title} and save.`,
      };
    }
  );

  // --- Import from the JSON files in Drive (same as the app's "Sync from Drive" buttons) ------

  const readJson = async (file) => {
    try {
      return await (await downloadDriveFile(file.id)).json();
    } catch (err) {
      if (err instanceof SyntaxError) throw new ToolError(`${file.name} in Drive is not valid JSON.`);
      throw err;
    }
  };

  async function importAll(collection, records, build) {
    const result = { imported: 0, skipped: [] };
    for (const raw of Array.isArray(records) ? records : []) {
      const label = raw?.title || raw?.name || raw?.tripName;
      if (!raw?.id || !label) continue;
      try {
        await store.upsert(collection, String(raw.id), (existing) => build(raw, existing));
        result.imported++;
      } catch (err) {
        if (!(err instanceof ToolError)) throw err;
        result.skipped.push(`${label}: ${err.message}`);
      }
    }
    return result;
  }

  async function syncRecipes(now) {
    const children = await listDriveChildren((await findSection(DRIVE_CONFIG.folders.recipes)).id);
    const byName = (name) => children.find((f) => f.name.toLowerCase() === name);
    const imagesDir = children.find((f) => f.name.toLowerCase() === 'images' && f.mimeType === FOLDER_MIME);
    const images = imagesDir ? await listDriveChildren(imagesDir.id) : [];
    const imageIds = new Map(
      images.filter((f) => f.mimeType.startsWith('image/')).map((f) => [f.name.toLowerCase(), f.id])
    );
    const [recipesFile, basesFile] = [byName('recipes.json'), byName('bases.json')];
    return {
      recipes: await importAll('recipes', recipesFile && (await readJson(recipesFile)), (raw, existing) =>
        recipeFromDrive(raw, {
          existing,
          driveImageId: imageIds.get(raw.image?.split('/').pop()?.toLowerCase()),
          member,
          now,
        })
      ),
      groceryBases: await importAll('groceryBases', basesFile && (await readJson(basesFile)), (raw, existing) =>
        groceryBaseFromDrive(raw, { existing, member, now })
      ),
    };
  }

  async function syncSettlements(now) {
    const section = await findSection(DRIVE_CONFIG.folders.settlements);
    const records = [];
    for (const folder of await listDriveChildren(section.id, { onlyFolders: true })) {
      for (const file of await listDriveChildren(folder.id)) {
        if (file.name.toLowerCase().endsWith('.json')) records.push(await readJson(file));
      }
    }
    return {
      settlements: await importAll('settlements', records, (raw, existing) =>
        settlementFromDrive(raw, { existing, member, now })
      ),
    };
  }

  tool(
    'destroy',
    'sync_from_drive',
    {
      title: 'Sync from Drive',
      description:
        'Re-imports the JSON files from the shared Drive folder. "recipes" covers recipes and grocery bases. Records with the same ID are overwritten, so edits made in the app are lost (paid marks are kept).',
      input: z.object({ what: z.enum(['recipes', 'settlements']) }),
    },
    async ({ what }) => {
      const now = new Date().toISOString();
      return what === 'recipes' ? syncRecipes(now) : syncSettlements(now);
    }
  );
}
