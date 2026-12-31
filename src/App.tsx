import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  UtensilsCrossed,
  Snowflake,
  Sun,
  Wallet,
  LogOut,
  CheckCircle2,
  CloudOff,
  ExternalLink,
} from 'lucide-react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { DRIVE_CONFIG } from './config';
import type {
  DriveFile,
  FamilyMember,
  GroceryBase,
  Recipe,
  Settlement,
  ShoppingList,
} from './types';
import {
  SCOPES,
  clearAccessToken,
  getAccessToken,
  hasValidAccessToken,
  initGoogleAuth,
  isGsiClientConfigured,
  setAccessToken,
} from './services/googleAuth';
import {
  checkServerDriveSession,
  clearDriveImageCache,
  clearServerDriveSession,
  downloadDriveJson,
  isDriveSessionAvailable,
  listFolderChildren,
  resolveHubSectionFolders,
  setServerDriveSessionActive,
} from './services/driveService';
import { LoginGate } from './components/LoginGate';
import { RecipesSection } from './components/RecipesSection';
import { TripsSection } from './components/TripsSection';
import { SettlementsSection } from './components/SettlementsSection';

type MainTab = 'recipes' | 'winter' | 'summer' | 'settlements';

const POPUP_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/unauthorized-domain',
]);

export const App: React.FC = () => {
  const [user, setUser] = useState<User | null>(null);
  const [member, setMember] = useState<FamilyMember | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [accessDeniedReason, setAccessDeniedReason] = useState<string | null>(null);
  const [missingDriveScope, setMissingDriveScope] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [showBrowserFallback, setShowBrowserFallback] = useState(false);

  const [driveConnected, setDriveConnected] = useState(false);
  const [sectionFolders, setSectionFolders] = useState<{
    recipes: DriveFile | null;
    winterTrips: DriveFile | null;
    summerTrips: DriveFile | null;
    settlements: DriveFile | null;
  }>({
    recipes: null,
    winterTrips: null,
    summerTrips: null,
    settlements: null,
  });
  const [recipesImagesFolderId, setRecipesImagesFolderId] = useState<string | null>(null);

  // Realtime Firestore state
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [bases, setBases] = useState<GroceryBase[]>([]);
  const [shoppingLists, setShoppingLists] = useState<ShoppingList[]>([]);
  const [settlements, setSettlements] = useState<Settlement[]>([]);

  const [syncingRecipes, setSyncingRecipes] = useState(false);
  const [syncingSettlements, setSyncingSettlements] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const params = new URLSearchParams(window.location.search);
  const initialTabParam = params.get('tab') as MainTab | null;
  const initialListId = params.get('list');
  const [activeTab, setActiveTab] = useState<MainTab>(
    initialTabParam && ['recipes', 'winter', 'summer', 'settlements'].includes(initialTabParam)
      ? initialTabParam
      : 'recipes'
  );

  const autoSyncedRef = useRef(false);
  const signingInRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3600);
  }, []);

  // Normalize 127.0.0.1 -> localhost for Firebase Auth & detect embedded preview iframe
  useEffect(() => {
    const standaloneUrl = new URL(window.location.href);
    if (standaloneUrl.hostname === '127.0.0.1') {
      standaloneUrl.hostname = 'localhost';
      window.location.replace(standaloneUrl.toString());
      return;
    }
    if (window.self !== window.top) {
      setShowBrowserFallback(true);
    }
    initGoogleAuth();
  }, []);

  const loadDriveSectionFolders = useCallback(async () => {
    if (!isDriveSessionAvailable()) return null;
    try {
      const folders = await resolveHubSectionFolders();
      setSectionFolders(folders);
      if (folders.recipes) {
        const recipeChildren = await listFolderChildren(folders.recipes.id, { onlyFolders: true });
        const imgDir = recipeChildren.find((f) => f.name.toLowerCase() === 'images') || null;
        setRecipesImagesFolderId(imgDir?.id || null);
      }
      setDriveConnected(true);
      return folders;
    } catch (err) {
      console.error('Drive section lookup failed:', err);
      setDriveConnected(false);
      return null;
    }
  }, []);

  const syncRecipesFromDrive = useCallback(
    async (
      currentMember: FamilyMember,
      foldersOverride?: typeof sectionFolders,
      silent = false
    ) => {
      const recipesFolder = (foldersOverride || sectionFolders).recipes;
      if (!recipesFolder || !isDriveSessionAvailable()) {
        if (!silent) notify('Connect Google Drive first to sync recipes.');
        return;
      }
      setSyncingRecipes(true);
      try {
        const children = await listFolderChildren(recipesFolder.id);
        const recipesFile = children.find((f) => f.name.toLowerCase() === 'recipes.json');
        const basesFile = children.find((f) => f.name.toLowerCase() === 'bases.json');
        const imagesDir = children.find(
          (f) => f.name.toLowerCase() === 'images' && f.mimeType === 'application/vnd.google-apps.folder'
        );

        const imageNameToId = new Map<string, string>();
        if (imagesDir) {
          setRecipesImagesFolderId(imagesDir.id);
          const imgs = await listFolderChildren(imagesDir.id, { onlyImages: true });
          for (const img of imgs) {
            imageNameToId.set(img.name.toLowerCase(), img.id);
          }
        }

        const now = new Date().toISOString();
        let importedRecipes = 0;
        let importedBases = 0;

        if (recipesFile) {
          const rawRecipes = await downloadDriveJson<Partial<Recipe>[]>(recipesFile.id);
          if (Array.isArray(rawRecipes)) {
            for (const r of rawRecipes) {
              if (!r.id || !r.title) continue;
              const fileName = r.image ? r.image.split('/').pop()?.toLowerCase() : undefined;
              const matchedImageId = fileName ? imageNameToId.get(fileName) : undefined;
              const existingRecipeSnap = await getDoc(doc(db, 'recipes', r.id));
              const existingRecipe = existingRecipeSnap.exists()
                ? (existingRecipeSnap.data() as Partial<Recipe>)
                : null;
              const recipeDoc: Recipe = {
                id: r.id,
                title: r.title,
                emoji: r.emoji || '🍲',
                image: r.image || '',
                ...(matchedImageId ? { driveImageId: matchedImageId } : {}),
                category: r.category || 'Dinner',
                prepTime: r.prepTime || '25 min',
                servings: Number(r.servings) || 2,
                healthRating: Number(r.healthRating) || 3,
                healthNote: r.healthNote || '',
                description: r.description || '',
                ingredients: Array.isArray(r.ingredients) ? r.ingredients : [],
                steps: Array.isArray(r.steps) ? r.steps : [],
                createdBy: existingRecipe?.createdBy || currentMember.uid,
                createdByName:
                  existingRecipe?.createdByName || currentMember.displayName || currentMember.email,
                createdAt: existingRecipe?.createdAt || now,
                updatedAt: now,
              };
              await setDoc(doc(db, 'recipes', recipeDoc.id), recipeDoc, { merge: true });
              importedRecipes++;
            }
          }
        }

        if (basesFile) {
          const rawBases = await downloadDriveJson<Partial<GroceryBase>[]>(basesFile.id);
          if (Array.isArray(rawBases)) {
            for (const b of rawBases) {
              if (!b.id || !b.name) continue;
              const existingBaseSnap = await getDoc(doc(db, 'groceryBases', b.id));
              const existingBase = existingBaseSnap.exists()
                ? (existingBaseSnap.data() as Partial<GroceryBase>)
                : null;
              const baseDoc: GroceryBase = {
                id: b.id,
                name: b.name,
                emoji: b.emoji || '🛒',
                description: b.description || '',
                enabledByDefault: Boolean(b.enabledByDefault),
                items: Array.isArray(b.items) ? b.items : [],
                createdBy: existingBase?.createdBy || currentMember.uid,
                updatedAt: now,
              };
              await setDoc(doc(db, 'groceryBases', baseDoc.id), baseDoc, { merge: true });
              importedBases++;
            }
          }
        }

        if (!silent) {
          notify(`Synced ${importedRecipes} recipes and ${importedBases} grocery bases from Drive.`);
        }
      } catch (err) {
        console.error('syncRecipesFromDrive error:', err);
        if (!silent) notify(err instanceof Error ? err.message : 'Failed to sync recipes.');
      } finally {
        setSyncingRecipes(false);
      }
    },
    [sectionFolders, notify]
  );

  const syncSettlementsFromDrive = useCallback(
    async (
      currentMember: FamilyMember,
      foldersOverride?: typeof sectionFolders,
      silent = false
    ) => {
      const settlementsFolder = (foldersOverride || sectionFolders).settlements;
      if (!settlementsFolder || !isDriveSessionAvailable()) {
        if (!silent) notify('Connect Google Drive first to sync settlements.');
        return;
      }
      setSyncingSettlements(true);
      try {
        const subFolders = await listFolderChildren(settlementsFolder.id, { onlyFolders: true });
        const now = new Date().toISOString();
        let importedCount = 0;

        for (const sub of subFolders) {
          const files = await listFolderChildren(sub.id);
          const jsonFiles = files.filter((f) => f.name.toLowerCase().endsWith('.json'));
          for (const jf of jsonFiles) {
            const raw = await downloadDriveJson<Partial<Settlement>>(jf.id);
            if (!raw.id || !raw.tripName) continue;
            const existingSnap = await getDoc(doc(db, 'settlements', raw.id));
            const existingData = existingSnap.exists() ? (existingSnap.data() as Settlement) : null;
            const existingPaidMap = new Map<string, boolean>();
            if (existingData) {
              for (const t of existingData.transfers || []) {
                existingPaidMap.set(t.id, Boolean(t.paid));
              }
            }
            const transfers = (raw.transfers || []).map((t) => ({
              ...t,
              paid: existingPaidMap.has(t.id) ? Boolean(existingPaidMap.get(t.id)) : Boolean(t.paid),
            }));
            const settlementDoc: Settlement = {
              id: raw.id,
              tripName: raw.tripName,
              date: raw.date || '',
              currency: raw.currency || 'EUR',
              totalCost: Number(raw.totalCost) || 0,
              notes: raw.notes || '',
              participants: raw.participants || [],
              transfers,
              expenses: raw.expenses || [],
              createdBy: existingData?.createdBy || currentMember.uid,
              updatedAt: now,
            };
            await setDoc(doc(db, 'settlements', settlementDoc.id), settlementDoc, { merge: true });
            importedCount++;
          }
        }

        if (!silent) {
          notify(`Synced ${importedCount} trip settlement(s) from Drive.`);
        }
      } catch (err) {
        console.error('syncSettlementsFromDrive error:', err);
        if (!silent) notify(err instanceof Error ? err.message : 'Failed to sync settlements.');
      } finally {
        setSyncingSettlements(false);
      }
    },
    [sectionFolders, notify]
  );

  // Verify Drive folder access through backend Admin SDK
  const verifyDriveAccess = useCallback(
    async (firebaseUser: User, driveAccessToken: string) => {
      setVerifying(true);
      setAccessDeniedReason(null);
      setMissingDriveScope(false);
      setAuthError(null);
      try {
        const idToken = await firebaseUser.getIdToken();
        const res = await fetch('/api/auth/verify-drive-access', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ driveAccessToken }),
        });
        const data = await res.json();
        if (!res.ok || !data.authorized) {
          clearAccessToken();
          setServerDriveSessionActive(false);
          setMember(null);
          setDriveConnected(false);
          setMissingDriveScope(data.reason === 'missing_drive_scope');
          setAccessDeniedReason(
            data.error || 'Your Google account does not have access to the family-hub folder.'
          );
          return null;
        }
        const verifiedMember = data.member as FamilyMember;
        setServerDriveSessionActive(true);
        setMember(verifiedMember);
        setMissingDriveScope(false);
        setAccessDeniedReason(null);
        const folders = await loadDriveSectionFolders();

        // First-time bootstrap from private Google Drive if Firestore collections are empty
        if (folders && !autoSyncedRef.current) {
          autoSyncedRef.current = true;
          const [recipesSnap, settlementsSnap] = await Promise.all([
            getDocs(collection(db, 'recipes')),
            getDocs(collection(db, 'settlements')),
          ]);
          if (recipesSnap.empty) {
            await syncRecipesFromDrive(verifiedMember, folders, true);
          }
          if (settlementsSnap.empty) {
            await syncSettlementsFromDrive(verifiedMember, folders, true);
          }
        }
        return verifiedMember;
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Verification failed.');
        return null;
      } finally {
        setVerifying(false);
      }
    },
    [loadDriveSectionFolders, syncRecipesFromDrive, syncSettlementsFromDrive]
  );

  // Firebase Auth listener
  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      if (!u) {
        clearAccessToken();
        setServerDriveSessionActive(false);
        clearDriveImageCache();
        setMember(null);
        setDriveConnected(false);
        setRecipes([]);
        setBases([]);
        setShoppingLists([]);
        setSettlements([]);
        setAuthLoading(false);
        return;
      }

      if (signingInRef.current) {
        setAuthLoading(false);
        return;
      }

      try {
        const snap = await getDoc(doc(db, 'members', u.uid));
        if (snap.exists() && snap.data()?.hasDriveAccess === true) {
          setMember(snap.data() as FamilyMember);
          const hasDrive = hasValidAccessToken() || (await checkServerDriveSession());
          if (hasDrive) {
            await loadDriveSectionFolders();
          } else {
            setDriveConnected(false);
          }
        } else {
          setMember(null);
        }
      } catch (err) {
        console.error('Failed to check member status:', err);
        setMember(null);
      } finally {
        setAuthLoading(false);
      }
    });
    return () => unsubAuth();
  }, [loadDriveSectionFolders]);

  // Attach Firestore realtime listeners ONLY when user is authenticated & verified Drive member
  useEffect(() => {
    if (!user || !member?.hasDriveAccess) return;

    const unsubs: Unsubscribe[] = [];

    unsubs.push(
      onSnapshot(
        collection(db, 'recipes'),
        (snap) => {
          const list = snap.docs.map((d) => ({ ...(d.data() as Recipe), id: d.id }));
          list.sort((a, b) => a.title.localeCompare(b.title));
          setRecipes(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'recipes')
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'groceryBases'),
        (snap) => {
          const list = snap.docs.map((d) => ({ ...(d.data() as GroceryBase), id: d.id }));
          list.sort((a, b) => Number(b.enabledByDefault) - Number(a.enabledByDefault));
          setBases(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'groceryBases')
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'shoppingLists'),
        (snap) => {
          const list = snap.docs.map((d) => ({ ...(d.data() as ShoppingList), id: d.id }));
          list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
          setShoppingLists(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'shoppingLists')
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'settlements'),
        (snap) => {
          const list = snap.docs.map((d) => ({ ...(d.data() as Settlement), id: d.id }));
          list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
          setSettlements(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'settlements')
      )
    );

    return () => {
      for (const fn of unsubs) fn();
    };
  }, [user, member]);

  const handleSignIn = async (forceConsent = false) => {
    const standaloneUrl = new URL(window.location.href);
    if (standaloneUrl.hostname === '127.0.0.1') {
      standaloneUrl.hostname = 'localhost';
      window.location.replace(standaloneUrl.toString());
      return;
    }

    signingInRef.current = true;
    setAuthError(null);
    setAccessDeniedReason(null);
    setMissingDriveScope(false);
    try {
      const provider = new GoogleAuthProvider();
      for (const scope of SCOPES) {
        provider.addScope(scope);
      }
      provider.setCustomParameters({
        prompt: forceConsent ? 'consent' : 'select_account',
        include_granted_scopes: 'true',
      });

      const result = await signInWithPopup(auth, provider);
      const cred = GoogleAuthProvider.credentialFromResult(result);
      const driveToken = cred?.accessToken;

      if (!driveToken) {
        setMissingDriveScope(true);
        setAccessDeniedReason(
          'Google Drive permission was not granted. Tap "Grant Google Drive Access" and check the Google Drive permission box (or "Select all").'
        );
        return;
      }

      setAccessToken(driveToken);
      await verifyDriveAccess(result.user, driveToken);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (POPUP_FALLBACK_CODES.has(code)) {
        setShowBrowserFallback(true);
      }
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed. Please try again.');
    } finally {
      signingInRef.current = false;
    }
  };

  const handleReconnectDrive = async () => {
    if (!user) return handleSignIn();
    try {
      if (isGsiClientConfigured()) {
        const token = await getAccessToken({ interactive: true });
        await verifyDriveAccess(user, token);
        notify('Google Drive reconnected!');
        return;
      }
      await handleSignIn(false);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not reconnect Google Drive.');
    }
  };

  const handleSignOut = async () => {
    clearAccessToken();
    clearDriveImageCache();
    await clearServerDriveSession();
    autoSyncedRef.current = false;
    setAccessDeniedReason(null);
    setMissingDriveScope(false);
    setAuthError(null);
    await signOut(auth);
  };

  const standaloneUrl = (() => {
    const u = new URL(window.location.href);
    if (u.hostname === '127.0.0.1') u.hostname = 'localhost';
    return u.toString();
  })();

  if (authLoading || !user || !member?.hasDriveAccess) {
    return (
      <LoginGate
        loading={authLoading}
        verifying={verifying}
        signedInEmail={user?.email}
        accessDeniedReason={accessDeniedReason}
        missingDriveScope={missingDriveScope}
        errorMessage={authError}
        showBrowserFallback={showBrowserFallback}
        standaloneUrl={standaloneUrl}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
      />
    );
  }

  const navItems: { id: MainTab; label: string; shortLabel: string; icon: React.ReactNode }[] = [
    {
      id: 'recipes',
      label: 'Recipes & Shop',
      shortLabel: 'Recipes',
      icon: <UtensilsCrossed className="h-4 w-4" />,
    },
    {
      id: 'winter',
      label: 'Winter Trips',
      shortLabel: 'Winter',
      icon: <Snowflake className="h-4 w-4" />,
    },
    {
      id: 'summer',
      label: 'Summer Trips',
      shortLabel: 'Summer',
      icon: <Sun className="h-4 w-4" />,
    },
    {
      id: 'settlements',
      label: 'Settlements & Balances',
      shortLabel: 'Balances',
      icon: <Wallet className="h-4 w-4" />,
    },
  ];

  return (
    <div className="min-h-screen bg-[#f8f7f4] pb-24 md:pb-12">
      {/* Top Header */}
      <header className="sticky top-0 z-30 border-b border-stone-200/80 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-xl shadow-inner">
              🏡
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-stone-900 sm:text-lg">
                Family Hub
              </h1>
              <a
                href={`https://drive.google.com/drive/folders/${DRIVE_CONFIG.rootFolderId}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-500 hover:text-[#1f6f54]"
              >
                {DRIVE_CONFIG.rootFolderName} Drive
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>

          {/* Desktop Tabs */}
          <nav className="hidden items-center gap-1 md:flex" aria-label="Main navigation">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex min-h-[42px] items-center gap-2 rounded-xl px-3.5 text-sm font-semibold transition ${
                  activeTab === item.id
                    ? 'bg-stone-900 text-white shadow-xs'
                    : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </nav>

          {/* Account & Drive Status */}
          <div className="flex items-center gap-2">
            {driveConnected ? (
              <span
                title="Synced with family-hub Google Drive folder"
                className="hidden items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 sm:inline-flex"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Drive Synced
              </span>
            ) : (
              <button
                type="button"
                onClick={handleReconnectDrive}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100"
              >
                <CloudOff className="h-3.5 w-3.5" />
                Reconnect Drive
              </button>
            )}

            {member.photoURL && (
              <img
                src={member.photoURL}
                alt={member.displayName}
                className="h-9 w-9 rounded-full border border-stone-200 object-cover"
              />
            )}

            <button
              type="button"
              onClick={handleSignOut}
              title={`Sign out (${member.email})`}
              aria-label="Sign out"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-stone-200 text-stone-600 transition hover:bg-stone-100 hover:text-stone-900"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        {activeTab === 'recipes' && (
          <RecipesSection
            member={member}
            recipes={recipes}
            bases={bases}
            shoppingLists={shoppingLists}
            driveConnected={driveConnected}
            recipesImagesFolderId={recipesImagesFolderId}
            syncingDrive={syncingRecipes}
            initialListId={initialListId}
            onSyncFromDrive={() => syncRecipesFromDrive(member)}
            onReconnectDrive={handleReconnectDrive}
            onNotify={notify}
          />
        )}

        {activeTab === 'winter' && (
          <TripsSection
            season="winter"
            sectionFolder={sectionFolders.winterTrips}
            driveConnected={driveConnected}
            onReconnectDrive={handleReconnectDrive}
            onNotify={notify}
          />
        )}

        {activeTab === 'summer' && (
          <TripsSection
            season="summer"
            sectionFolder={sectionFolders.summerTrips}
            driveConnected={driveConnected}
            onReconnectDrive={handleReconnectDrive}
            onNotify={notify}
          />
        )}

        {activeTab === 'settlements' && (
          <SettlementsSection
            member={member}
            settlements={settlements}
            driveConnected={driveConnected}
            syncingDrive={syncingSettlements}
            onSyncFromDrive={() => syncSettlementsFromDrive(member)}
            onReconnectDrive={handleReconnectDrive}
            onNotify={notify}
          />
        )}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav
        className="safe-pb fixed inset-x-0 bottom-0 z-30 border-t border-stone-200 bg-white/95 px-2 pt-1.5 backdrop-blur-md md:hidden"
        aria-label="Mobile navigation"
      >
        <div className="grid grid-cols-4 gap-1">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-semibold transition ${
                  active ? 'bg-emerald-50 text-[#1f6f54]' : 'text-stone-500'
                }`}
              >
                {item.icon}
                <span>{item.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 bottom-24 z-50 rounded-2xl bg-stone-900 px-4 py-3 text-sm font-medium text-white shadow-xl md:bottom-6"
        >
          {toast}
        </div>
      )}
    </div>
  );
};

export default App;
