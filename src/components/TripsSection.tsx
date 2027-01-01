import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Snowflake,
  Sun,
  FolderPlus,
  Upload,
  ExternalLink,
  RefreshCw,
  ArrowLeft,
  Image as ImageIcon,
  FileText,
  X,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import type { DriveFile } from '../types';
import {
  createDriveFolder,
  listFolderChildren,
  uploadFileToDrive,
} from '../services/driveService';
import { DriveImage } from './DriveImage';
import { ConfirmModal } from './ConfirmModal';

interface TripsSectionProps {
  season: 'winter' | 'summer';
  initialTripId?: string | null;
  sectionFolder: DriveFile | null;
  driveConnected: boolean;
  onReconnectDrive: () => void;
  onNotify: (msg: string) => void;
}

function parseTripLabel(folderName: string): { place: string; dateBadge: string | null } {
  const parts = folderName.split(/\s*-\s*/);
  if (parts.length >= 2) {
    const place = parts[0].trim();
    const rest = parts.slice(1).join('/').trim();
    return { place, dateBadge: rest };
  }
  return { place: folderName, dateBadge: null };
}

const DESTINATION_COVERS: Record<string, { image: string; subtitle: string }> = {
  ischgl: { image: '/covers/ischgl.jpg', subtitle: 'Silvretta Arena, Tyrol' },
  jasna: { image: '/covers/jasna.jpg', subtitle: 'Chopok · Low Tatras, Slovakia' },
  kitzbuhel: { image: '/covers/kitzbuhel.jpg', subtitle: 'KitzSki · Tyrol, Austria' },
  semmering: { image: '/covers/semmering.jpg', subtitle: 'Zauberberg · Lower Austria' },
  skiwelt: { image: '/covers/skiwelt.jpg', subtitle: 'Wilder Kaiser – Brixental' },
  solden: { image: '/covers/solden.jpg', subtitle: 'Ötztal Glacier · 3,000m Peaks' },
  others: { image: '/covers/others.jpg', subtitle: 'Slovak Slopes & Winter Trips' },
  egypt: { image: '/covers/egypt.jpg', subtitle: 'Red Sea Coast, Egypt' },
  turkey: { image: '/covers/turkey.jpg', subtitle: 'Turquoise Coast, Turkey' },
};

function getDestinationMeta(place: string): { image: string; subtitle: string } | null {
  const normalized = place
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  for (const [key, meta] of Object.entries(DESTINATION_COVERS)) {
    if (normalized === key || normalized.includes(key)) {
      return meta;
    }
  }
  return null;
}

export const TripsSection: React.FC<TripsSectionProps> = ({
  season,
  initialTripId,
  sectionFolder,
  driveConnected,
  onReconnectDrive,
  onNotify,
}) => {
  const [trips, setTrips] = useState<DriveFile[]>([]);
  const [loadingTrips, setLoadingTrips] = useState(false);
  const [tripsError, setTripsError] = useState<string | null>(null);

  const [activeTrip, setActiveTrip] = useState<DriveFile | null>(null);
  const [tripFiles, setTripFiles] = useState<DriveFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);

  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [showNewFolderModal, setShowNewFolderModal] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const [confirmState, setConfirmState] = useState<{
    title: string;
    actionDescription: string;
    targetLabel: string;
    itemCount: number;
    confirmLabel: string;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const isWinter = season === 'winter';
  const title = isWinter ? 'Winter Trips' : 'Summer Trips';

  const loadTrips = useCallback(async () => {
    if (!driveConnected || !sectionFolder) return;
    setLoadingTrips(true);
    setTripsError(null);
    try {
      const folders = await listFolderChildren(sectionFolder.id, { onlyFolders: true });
      setTrips(folders);
    } catch (err) {
      setTripsError(err instanceof Error ? err.message : 'Unable to sync folders from Drive.');
    } finally {
      setLoadingTrips(false);
    }
  }, [driveConnected, sectionFolder]);

  const loadTripFiles = useCallback(
    async (trip: DriveFile) => {
      if (!driveConnected) return;
      setLoadingFiles(true);
      try {
        const files = await listFolderChildren(trip.id);
        setTripFiles(files.filter((f) => f.mimeType !== 'application/vnd.google-apps.folder'));
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to load album files.');
      } finally {
        setLoadingFiles(false);
      }
    },
    [driveConnected, onNotify]
  );

  useEffect(() => {
    setActiveTrip(null);
    setTripFiles([]);
    if (driveConnected && sectionFolder) {
      loadTrips();
    }
  }, [season, driveConnected, sectionFolder, loadTrips]);

  const openTrip = (trip: DriveFile) => {
    setActiveTrip(trip);
    loadTripFiles(trip);
  };

  // Open the trip from a ?trip=<id> link once the folders are loaded
  const pendingTripId = useRef(initialTripId);
  useEffect(() => {
    const linked = trips.find((t) => t.id === pendingTripId.current);
    if (!linked) return;
    pendingTripId.current = null;
    openTrip(linked);
  }, [trips]);

  const handleRequestCreateTrip = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newFolderName.trim();
    if (!cleaned || !sectionFolder) return;
    setShowNewFolderModal(false);
    setConfirmState({
      title: `Create ${isWinter ? 'Winter' : 'Summer'} Trip Folder`,
      actionDescription: `Create a new trip subfolder inside family-hub/${title} in Google Drive.`,
      targetLabel: cleaned,
      itemCount: 1,
      confirmLabel: 'Create Folder',
      onConfirm: async () => {
        await createDriveFolder(sectionFolder.id, cleaned);
        setNewFolderName('');
        await loadTrips();
        onNotify(`Created trip folder "${cleaned}" in Google Drive!`);
      },
    });
  };

  const handleFileSelection = (filesList: FileList | null) => {
    if (!filesList || filesList.length === 0 || !activeTrip) return;
    const files = Array.from(filesList);
    setConfirmState({
      title: 'Upload Photos to Trip Album',
      actionDescription: `Upload selected photo(s)/file(s) into your shared Google Drive trip folder.`,
      targetLabel: `${activeTrip.name} (${files.map((f) => f.name).slice(0, 3).join(', ')}${files.length > 3 ? '...' : ''})`,
      itemCount: files.length,
      confirmLabel: `Upload ${files.length} File${files.length === 1 ? '' : 's'}`,
      onConfirm: async () => {
        for (const f of files) {
          await uploadFileToDrive(activeTrip.id, f);
        }
        await loadTripFiles(activeTrip);
        onNotify(`Uploaded ${files.length} file${files.length === 1 ? '' : 's'} to ${activeTrip.name}!`);
      },
    });
  };

  const runConfirm = async () => {
    if (!confirmState) return;
    setConfirmBusy(true);
    try {
      await confirmState.onConfirm();
      setConfirmState(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Google Drive action failed.');
    } finally {
      setConfirmBusy(false);
    }
  };

  const imageFiles = tripFiles.filter((f) => f.mimeType.startsWith('image/'));
  const otherFiles = tripFiles.filter((f) => !f.mimeType.startsWith('image/'));

  if (!driveConnected) {
    return (
      <div className="rounded-3xl border border-stone-200 bg-white p-8 text-center shadow-2xs">
        <div
          className={`mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl ${
            isWinter ? 'bg-sky-50 text-sky-600' : 'bg-amber-50 text-amber-600'
          }`}
        >
          {isWinter ? <Snowflake className="h-7 w-7" /> : <Sun className="h-7 w-7" />}
        </div>
        <h2 className="text-xl font-bold text-stone-900">{title}</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-stone-600">
          Reconnect Google Drive to load your synced {title.toLowerCase()} folders and private photo
          albums.
        </p>
        <button
          type="button"
          onClick={onReconnectDrive}
          className="gsi-material-button mx-auto mt-5 inline-flex min-h-[46px] items-center gap-3 rounded-xl border border-stone-300 bg-white px-5 py-2.5 text-sm font-semibold text-stone-800 shadow-xs transition hover:bg-stone-50"
        >
          <svg
            version="1.1"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 48 48"
            className="h-5 w-5 shrink-0"
            aria-hidden="true"
          >
            <path
              fill="#EA4335"
              d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
            />
            <path
              fill="#4285F4"
              d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
            />
            <path
              fill="#FBBC05"
              d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
            />
            <path
              fill="#34A853"
              d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z"
            />
          </svg>
          <span>Connect Google Drive</span>
        </button>
      </div>
    );
  }

  // DETAIL ALBUM VIEW
  if (activeTrip) {
    const parsed = parseTripLabel(activeTrip.name);
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setActiveTrip(null);
                setLightboxIdx(null);
              }}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 text-sm font-semibold text-stone-700 hover:bg-stone-50"
            >
              <ArrowLeft className="h-4 w-4" />
              All {title}
            </button>
            <div>
              <h2 className="text-xl font-bold text-stone-900">{parsed.place}</h2>
              {parsed.dateBadge && (
                <p className="text-xs font-medium text-stone-500">{parsed.dateBadge}</p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => loadTripFiles(activeTrip)}
              disabled={loadingFiles}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 text-sm font-medium text-stone-700 hover:bg-stone-50"
            >
              <RefreshCw className={`h-4 w-4 ${loadingFiles ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            {activeTrip.webViewLink && (
              <a
                href={activeTrip.webViewLink}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 text-sm font-medium text-stone-700 hover:bg-stone-50"
              >
                <ExternalLink className="h-4 w-4" />
                Open in Drive
              </a>
            )}
            <label className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl bg-[#1f6f54] px-4 text-sm font-semibold text-white shadow-xs transition hover:bg-[#175741]">
              <Upload className="h-4 w-4" />
              Upload Photos
              <input
                type="file"
                multiple
                accept="image/*,video/*,.pdf"
                className="hidden"
                onChange={(e) => {
                  handleFileSelection(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>

        {loadingFiles ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="aspect-square animate-pulse rounded-2xl bg-stone-200/70" />
            ))}
          </div>
        ) : tripFiles.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-stone-300 bg-white p-12 text-center">
            <ImageIcon className="mx-auto h-10 w-10 text-stone-300" />
            <h3 className="mt-3 text-base font-semibold text-stone-900">Album is empty</h3>
            <p className="mt-1 text-sm text-stone-500">
              Upload photos right here or drop them into{' '}
              <span className="font-medium text-stone-700">
                family-hub/{title}/{activeTrip.name}
              </span>{' '}
              in Google Drive — they sync automatically!
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {imageFiles.length > 0 && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {imageFiles.map((file, idx) => (
                  <button
                    key={file.id}
                    type="button"
                    onClick={() => setLightboxIdx(idx)}
                    className="group relative aspect-square overflow-hidden rounded-2xl border border-stone-200 bg-stone-100"
                  >
                    <DriveImage
                      fileId={file.id}
                      alt={file.name}
                      className="h-full w-full transition duration-300 group-hover:scale-105"
                      driveConnected={driveConnected}
                    />
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/65 via-black/20 to-transparent p-2.5 text-left opacity-0 transition group-hover:opacity-100">
                      <p className="truncate text-xs font-medium text-white">{file.name}</p>
                    </div>
                  </button>
                ))}
              </div>
            )}

            {otherFiles.length > 0 && (
              <div className="rounded-2xl border border-stone-200 bg-white p-4">
                <h4 className="mb-2 text-xs font-bold tracking-wider text-stone-500 uppercase">
                  Other Files &amp; Videos ({otherFiles.length})
                </h4>
                <ul className="divide-y divide-stone-100">
                  {otherFiles.map((f) => (
                    <li key={f.id} className="flex items-center justify-between py-2.5 text-sm">
                      <span className="flex items-center gap-2 text-stone-800">
                        <FileText className="h-4 w-4 text-stone-400" />
                        {f.name}
                      </span>
                      {f.webViewLink && (
                        <a
                          href={f.webViewLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-1 text-xs font-semibold text-[#1f6f54] hover:underline"
                        >
                          Open <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Lightbox */}
        {lightboxIdx !== null && imageFiles[lightboxIdx] && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4"
            role="dialog"
            aria-modal="true"
          >
            <button
              type="button"
              onClick={() => setLightboxIdx(null)}
              aria-label="Close photo viewer"
              className="absolute top-4 right-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
            >
              <X className="h-6 w-6" />
            </button>
            {imageFiles.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIdx((i) => (i === null ? 0 : (i - 1 + imageFiles.length) % imageFiles.length))
                  }
                  aria-label="Previous photo"
                  className="absolute left-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
                >
                  <ChevronLeft className="h-6 w-6" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIdx((i) => (i === null ? 0 : (i + 1) % imageFiles.length))
                  }
                  aria-label="Next photo"
                  className="absolute right-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
                >
                  <ChevronRight className="h-6 w-6" />
                </button>
              </>
            )}
            <div className="flex max-h-[85vh] max-w-4xl flex-col items-center">
              <DriveImage
                fileId={imageFiles[lightboxIdx].id}
                alt={imageFiles[lightboxIdx].name}
                className="max-h-[78vh] w-auto rounded-xl object-contain"
                driveConnected={driveConnected}
              />
              <div className="mt-3 flex items-center gap-4 text-sm text-white/90">
                <span>{imageFiles[lightboxIdx].name}</span>
                {imageFiles[lightboxIdx].webViewLink && (
                  <a
                    href={imageFiles[lightboxIdx].webViewLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-300 hover:underline"
                  >
                    Open in Drive <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>
          </div>
        )}

        <ConfirmModal
          open={Boolean(confirmState)}
          title={confirmState?.title || ''}
          actionDescription={confirmState?.actionDescription || ''}
          targetLabel={confirmState?.targetLabel || ''}
          itemCount={confirmState?.itemCount}
          confirmLabel={confirmState?.confirmLabel}
          busy={confirmBusy}
          onConfirm={runConfirm}
          onCancel={() => setConfirmState(null)}
        />
      </div>
    );
  }

  // TRIP FOLDERS GRID VIEW
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className={`flex h-11 w-11 items-center justify-center rounded-2xl ${
              isWinter ? 'bg-sky-100 text-sky-700' : 'bg-amber-100 text-amber-700'
            }`}
          >
            {isWinter ? <Snowflake className="h-6 w-6" /> : <Sun className="h-6 w-6" />}
          </div>
          <div>
            <h2 className="text-xl font-bold text-stone-900">{title}</h2>
            <p className="text-xs text-stone-500">
              Synced live from Google Drive · family-hub/{title}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadTrips}
            disabled={loadingTrips}
            className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 text-sm font-medium text-stone-700 hover:bg-stone-50"
          >
            <RefreshCw className={`h-4 w-4 ${loadingTrips ? 'animate-spin' : ''}`} />
            Sync Folders
          </button>
          {sectionFolder?.webViewLink && (
            <a
              href={sectionFolder.webViewLink}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 text-sm font-medium text-stone-700 hover:bg-stone-50"
            >
              <ExternalLink className="h-4 w-4" />
              Drive Folder
            </a>
          )}
          <button
            type="button"
            onClick={() => setShowNewFolderModal(true)}
            className={`flex min-h-[44px] items-center gap-2 rounded-xl px-4 text-sm font-semibold text-white shadow-xs transition ${
              isWinter
                ? 'bg-sky-700 hover:bg-sky-800'
                : 'bg-amber-600 hover:bg-amber-700'
            }`}
          >
            <FolderPlus className="h-4 w-4" />
            New Trip
          </button>
        </div>
      </div>

      {tripsError && (
        <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {tripsError}
        </div>
      )}

      {loadingTrips ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-44 animate-pulse rounded-2xl bg-stone-200/70" />
          ))}
        </div>
      ) : trips.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-stone-300 bg-white p-12 text-center">
          <p className="text-base font-semibold text-stone-800">No trip folders yet</p>
          <p className="mt-1 text-sm text-stone-500">
            Create a trip folder here or inside Google Drive and it will appear automatically.
          </p>
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {trips.map((trip) => {
            const parsed = parseTripLabel(trip.name);
            const cover = getDestinationMeta(parsed.place);
            return (
              <div
                key={trip.id}
                className="group overflow-hidden rounded-2xl border border-stone-200/90 bg-white shadow-2xs transition hover:border-stone-300 hover:shadow-lg"
              >
                <button
                  type="button"
                  onClick={() => openTrip(trip)}
                  className="relative block h-48 w-full overflow-hidden text-left"
                >
                  {cover ? (
                    <>
                      <img
                        src={cover.image}
                        alt={parsed.place}
                        loading="lazy"
                        className="absolute inset-0 h-full w-full object-cover transition duration-500 group-hover:scale-105"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-black/20" />
                    </>
                  ) : (
                    <div
                      className={`absolute inset-0 ${
                        isWinter
                          ? 'bg-gradient-to-br from-sky-900 via-slate-800 to-sky-700'
                          : 'bg-gradient-to-br from-amber-500 via-orange-500 to-rose-500'
                      }`}
                    />
                  )}

                  <div className="relative flex h-full flex-col justify-between p-5 text-white">
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-full bg-black/35 px-2.5 py-1 text-xs font-semibold backdrop-blur-sm">
                        {isWinter ? '⛷️ Winter' : '🏖️ Summer'}
                      </span>
                      {parsed.dateBadge && (
                        <span className="rounded-full bg-black/45 px-2.5 py-1 text-xs font-semibold backdrop-blur-sm">
                          {parsed.dateBadge}
                        </span>
                      )}
                    </div>
                    <div>
                      <h3 className="text-2xl font-bold tracking-tight drop-shadow-xs">
                        {parsed.place}
                      </h3>
                      {cover?.subtitle && (
                        <p className="mt-0.5 text-xs font-medium text-white/85 drop-shadow-xs">
                          {cover.subtitle}
                        </p>
                      )}
                    </div>
                  </div>
                </button>

                <div className="flex items-center justify-between px-5 py-3">
                  <button
                    type="button"
                    onClick={() => openTrip(trip)}
                    className="min-h-[40px] text-sm font-semibold text-[#1f6f54] hover:underline"
                  >
                    Open Album →
                  </button>
                  {trip.webViewLink && (
                    <a
                      href={trip.webViewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-h-[40px] items-center gap-1 text-xs font-medium text-stone-500 hover:text-stone-800"
                    >
                      Drive <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* New Trip Folder Modal */}
      {showNewFolderModal && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleRequestCreateTrip}
            className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-2xl"
          >
            <h3 className="text-lg font-bold text-stone-900">New {isWinter ? 'Winter' : 'Summer'} Trip</h3>
            <p className="mt-1 text-xs text-stone-500">
              Creates a synced album folder inside <span className="font-medium">family-hub/{title}</span>.
            </p>
            <input
              type="text"
              required
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={isWinter ? 'e.g. Zillertal - 01-2027' : 'e.g. Greece - 07-2027'}
              className="mt-4 min-h-[44px] w-full rounded-xl border border-stone-200 px-3.5 text-sm"
            />
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewFolderModal(false)}
                className="min-h-[44px] rounded-xl border border-stone-200 px-4 text-sm font-medium text-stone-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] rounded-xl bg-[#1f6f54] px-5 text-sm font-semibold text-white hover:bg-[#175741]"
              >
                Continue
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmState)}
        title={confirmState?.title || ''}
        actionDescription={confirmState?.actionDescription || ''}
        targetLabel={confirmState?.targetLabel || ''}
        itemCount={confirmState?.itemCount}
        confirmLabel={confirmState?.confirmLabel}
        busy={confirmBusy}
        onConfirm={runConfirm}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
};
