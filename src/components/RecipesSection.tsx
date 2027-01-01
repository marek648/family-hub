import React, { useMemo, useState } from 'react';
import {
  Search,
  Plus,
  Trash2,
  ShoppingCart,
  Check,
  Copy,
  Share2,
  RotateCcw,
  RefreshCw,
  X,
  Leaf,
  Clock,
  Users,
  UtensilsCrossed,
  ListChecks,
  Package,
  Upload,
  Pencil,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import { doc, setDoc, deleteDoc, updateDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { AISLES, AISLE_ICONS, DEFAULT_AISLE, normalizeAisle, RECIPE_CATEGORIES } from '../config';
import type {
  FamilyMember,
  GroceryBase,
  Ingredient,
  Recipe,
  ShoppingList,
  ShoppingListItem,
} from '../types';
import { ConfirmModal } from './ConfirmModal';
import { DriveImage } from './DriveImage';
import { uploadFileToDrive } from '../services/driveService';
import {
  buildMergedShoppingItems,
  formatShoppingItemAmount,
  formatSingleAmount,
  rebuildListFromCurrentData,
} from '../utils/shoppingList';

interface RecipesSectionProps {
  member: FamilyMember;
  recipes: Recipe[];
  bases: GroceryBase[];
  shoppingLists: ShoppingList[];
  driveConnected: boolean;
  recipesImagesFolderId: string | null;
  syncingDrive: boolean;
  initialListId?: string | null;
  onSyncFromDrive: () => Promise<void>;
  onReconnectDrive: () => void;
  onNotify: (msg: string) => void;
}

type SubTab = 'recipes' | 'bases' | 'lists';

function formatAmount(amount: number, unit: string): string {
  return formatSingleAmount(amount, unit);
}

function parsePrepMinutes(prepTime: string): number {
  const m = prepTime.match(/\d+/);
  return m ? Number(m[0]) : 999;
}

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || `item-${Date.now()}`
  );
}

function getHealthMeta(rating: number, healthNote?: string): {
  emoji: string;
  shortLabel: string;
  defaultNote: string;
  badgeClass: string;
  softClass: string;
} {
  const r = Math.min(5, Math.max(1, Math.round(rating || 3)));
  const defaults: Record<
    number,
    { emoji: string; label: string; note: string; badgeClass: string; softClass: string }
  > = {
    1: {
      emoji: '💀',
      label: 'Total suicide',
      note: 'Total suicide — call an ambulance (but after seconds).',
      badgeClass: 'bg-red-700/95',
      softClass: 'bg-red-50 text-red-900',
    },
    2: {
      emoji: '💣',
      label: 'Cholesterol bomb',
      note: 'Cholesterol bomb — deliciously reckless comfort food.',
      badgeClass: 'bg-rose-600/95',
      softClass: 'bg-rose-50 text-rose-900',
    },
    3: {
      emoji: '😈',
      label: 'Worth the calories',
      note: 'Worth the calories — balanced enough to look the other way.',
      badgeClass: 'bg-amber-600/95',
      softClass: 'bg-amber-50 text-amber-950',
    },
    4: {
      emoji: '💪',
      label: 'Clean-ish gains',
      note: 'Clean-ish gains — mostly saintly with a tasty twist.',
      badgeClass: 'bg-emerald-600/95',
      softClass: 'bg-emerald-50 text-emerald-900',
    },
    5: {
      emoji: '🌿',
      label: 'Pure saint',
      note: 'Pure saint — your doctor would frame this recipe.',
      badgeClass: 'bg-emerald-700/95',
      softClass: 'bg-emerald-50 text-emerald-900',
    },
  };

  const base = defaults[r];
  const note = (healthNote || '').trim();
  const dashPart = note.includes('—') ? note.split('—')[0].trim() : '';
  const shortLabel = dashPart && dashPart.length <= 30 ? dashPart : base.label;
  const emoji =
    shortLabel.toLowerCase().includes('suicide') ? '💀' : base.emoji;

  return {
    emoji,
    shortLabel,
    defaultNote: base.note,
    badgeClass: base.badgeClass,
    softClass: base.softClass,
  };
}

export const RecipesSection: React.FC<RecipesSectionProps> = ({
  member,
  recipes,
  bases,
  shoppingLists,
  driveConnected,
  recipesImagesFolderId,
  syncingDrive,
  initialListId,
  onSyncFromDrive,
  onReconnectDrive,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<SubTab>(initialListId ? 'lists' : 'recipes');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [healthyOnly, setHealthyOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'default' | 'health-desc' | 'time-asc'>('default');

  const [selectedRecipeIds, setSelectedRecipeIds] = useState<string[]>([]);
  const [recipeServings, setRecipeServings] = useState<Record<string, number>>({});
  const [activeBaseIds, setActiveBaseIds] = useState<Record<string, boolean>>({});
  const [activeListId, setActiveListId] = useState<string | null>(initialListId || null);

  const [viewingRecipe, setViewingRecipe] = useState<Recipe | null>(null);
  const [editingRecipe, setEditingRecipe] = useState<Recipe | null>(null);
  const [showAddRecipe, setShowAddRecipe] = useState(false);
  const [showCreateListModal, setShowCreateListModal] = useState(false);
  const [newListTitle, setNewListTitle] = useState('');
  const [extraItemName, setExtraItemName] = useState('');
  const [extraItemAisle, setExtraItemAisle] = useState<string>(DEFAULT_AISLE);

  const activeViewingRecipe = useMemo(
    () => (viewingRecipe ? recipes.find((r) => r.id === viewingRecipe.id) || viewingRecipe : null),
    [viewingRecipe, recipes]
  );

  // Add / Edit Recipe form state
  const [formTitle, setFormTitle] = useState('');
  const [formEmoji, setFormEmoji] = useState('🍲');
  const [formCategory, setFormCategory] = useState<string>('Dinner');
  const [formPrepTime, setFormPrepTime] = useState('25 min');
  const [formServings, setFormServings] = useState(2);
  const [formHealthRating, setFormHealthRating] = useState(4);
  const [formHealthNote, setFormHealthNote] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formIngredients, setFormIngredients] = useState<
    { name: string; amount: string; unit: string; aisle: string }[]
  >([{ name: '', amount: '100', unit: 'g', aisle: 'Vegetables' }]);
  const [formSteps, setFormSteps] = useState<string[]>(['']);
  const [formPhotoFile, setFormPhotoFile] = useState<File | null>(null);
  const [savingRecipe, setSavingRecipe] = useState(false);

  // Add / Edit Base modal state
  const [showBaseForm, setShowBaseForm] = useState(false);
  const [editingBase, setEditingBase] = useState<GroceryBase | null>(null);
  const [baseFormName, setBaseFormName] = useState('');
  const [baseFormEmoji, setBaseFormEmoji] = useState('🧺');
  const [baseFormDesc, setBaseFormDesc] = useState('');
  const [baseFormEnabledDefault, setBaseFormEnabledDefault] = useState(false);
  const [baseFormItems, setBaseFormItems] = useState<
    { name: string; amount: string; unit: string; aisle: string }[]
  >([{ name: '', amount: '1', unit: 'pcs', aisle: DEFAULT_AISLE }]);
  const [savingBase, setSavingBase] = useState(false);

  // Quick Add Base & staple form
  const [newBaseName, setNewBaseName] = useState('');
  const [newBaseEmoji, setNewBaseEmoji] = useState('🧺');
  const [newBaseDesc, setNewBaseDesc] = useState('');
  const [newStapleTargetBaseId, setNewStapleTargetBaseId] = useState<string>('');
  const [stapleName, setStapleName] = useState('');
  const [stapleAmount, setStapleAmount] = useState('1');
  const [stapleUnit, setStapleUnit] = useState('pcs');
  const [stapleAisle, setStapleAisle] = useState<string>(DEFAULT_AISLE);

  // Confirmation modal state
  const [confirmState, setConfirmState] = useState<{
    title: string;
    actionDescription: string;
    targetLabel: string;
    itemCount?: number;
    confirmLabel: string;
    destructive?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const isBaseEnabled = (base: GroceryBase): boolean => {
    if (base.id in activeBaseIds) return activeBaseIds[base.id];
    return base.enabledByDefault;
  };

  const enabledBases = useMemo(
    () => bases.filter((b) => isBaseEnabled(b)),
    [bases, activeBaseIds]
  );

  const filteredRecipes = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = recipes.filter((r) => {
      if (category !== 'All' && r.category !== category) return false;
      if (healthyOnly && (r.healthRating || 0) < 4) return false;
      if (!q) return true;
      const inTitle = r.title.toLowerCase().includes(q);
      const inDesc = (r.description || '').toLowerCase().includes(q);
      const inIng = r.ingredients.some((i) => i.name.toLowerCase().includes(q));
      return inTitle || inDesc || inIng;
    });

    if (sortBy === 'health-desc') {
      return [...list].sort((a, b) => (b.healthRating || 0) - (a.healthRating || 0));
    }
    if (sortBy === 'time-asc') {
      return [...list].sort((a, b) => parsePrepMinutes(a.prepTime) - parsePrepMinutes(b.prepTime));
    }
    return list;
  }, [recipes, search, category, healthyOnly, sortBy]);

  const currentList = useMemo(() => {
    if (activeListId) {
      const found = shoppingLists.find((l) => l.id === activeListId);
      if (found) return found;
    }
    return shoppingLists[0] || null;
  }, [shoppingLists, activeListId]);

  const toggleRecipeSelect = (id: string) => {
    setSelectedRecipeIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const getServingsFor = (recipe: Recipe) => recipeServings[recipe.id] ?? recipe.servings ?? 2;

  const openCreateListModal = () => {
    if (selectedRecipeIds.length === 0 && enabledBases.length === 0) {
      onNotify('Select at least one recipe or grocery base first.');
      return;
    }
    const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    setNewListTitle(`Family Shop — ${today}`);
    setShowCreateListModal(true);
  };

  const handleCreateShoppingList = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newListTitle.trim() || 'Family Shopping List';
    const entries: { ingredient: Ingredient; scale: number; sourceLabel: string }[] = [];
    const sources: string[] = [];

    for (const rid of selectedRecipeIds) {
      const recipe = recipes.find((r) => r.id === rid);
      if (!recipe) continue;
      const desired = getServingsFor(recipe);
      const scale = desired / Math.max(1, recipe.servings || 1);
      const label = `${recipe.emoji || '🍲'} ${recipe.title} (${desired}p)`;
      sources.push(label);
      for (const ing of recipe.ingredients) {
        entries.push({ ingredient: ing, scale, sourceLabel: recipe.title });
      }
    }

    for (const base of enabledBases) {
      sources.push(`${base.emoji || '🧺'} ${base.name}`);
      for (const ing of base.items) {
        entries.push({ ingredient: ing, scale: 1, sourceLabel: base.name });
      }
    }

    const items = buildMergedShoppingItems(entries);
    const id = `list-${Date.now()}`;
    const now = new Date().toISOString();
    const newList: ShoppingList = {
      id,
      title,
      sources,
      items,
      createdBy: member.uid,
      createdByName: member.displayName || member.email,
      createdAt: now,
      updatedAt: now,
    };

    try {
      await setDoc(doc(db, 'shoppingLists', id), newList);
      setActiveListId(id);
      setShowCreateListModal(false);
      setSubTab('lists');
      setSelectedRecipeIds([]);
      onNotify(`Created shared list "${title}"!`);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `shoppingLists/${id}`);
    }
  };

  const handleRefreshShoppingList = async (list: ShoppingList) => {
    const { items, matchedSources } = rebuildListFromCurrentData(list, recipes, bases);
    if (matchedSources === 0) {
      onNotify('Could not match recipes or bases on this list to refresh.');
      return;
    }
    try {
      await updateDoc(doc(db, 'shoppingLists', list.id), {
        items,
        updatedAt: new Date().toISOString(),
      });
      onNotify(`Refreshed "${list.title}" (${items.length} merged items).`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `shoppingLists/${list.id}`);
    }
  };

  const handleToggleListItem = async (list: ShoppingList, itemKey: string) => {
    const updatedItems = list.items.map((item) =>
      item.key === itemKey ? { ...item, checked: !item.checked } : item
    );
    try {
      await updateDoc(doc(db, 'shoppingLists', list.id), {
        items: updatedItems,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `shoppingLists/${list.id}`);
    }
  };

  const handleAddExtraItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentList || !extraItemName.trim()) return;
    const name = extraItemName.trim();
    const key = `extra-${Date.now()}`;
    const updatedItems: ShoppingListItem[] = [
      ...currentList.items,
      {
        key,
        name,
        amount: 1,
        unit: 'pcs',
        aisle: extraItemAisle,
        checked: false,
        sources: ['Quick add'],
      },
    ];
    try {
      await updateDoc(doc(db, 'shoppingLists', currentList.id), {
        items: updatedItems,
        updatedAt: new Date().toISOString(),
      });
      setExtraItemName('');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `shoppingLists/${currentList.id}`);
    }
  };

  const handleRemoveListItem = async (list: ShoppingList, itemKey: string) => {
    const updatedItems = list.items.filter((i) => i.key !== itemKey);
    try {
      await updateDoc(doc(db, 'shoppingLists', list.id), {
        items: updatedItems,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `shoppingLists/${list.id}`);
    }
  };

  const handleResetChecks = async (list: ShoppingList) => {
    const updatedItems = list.items.map((i) => ({ ...i, checked: false }));
    try {
      await updateDoc(doc(db, 'shoppingLists', list.id), {
        items: updatedItems,
        updatedAt: new Date().toISOString(),
      });
      onNotify('Reset all checkmarks.');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `shoppingLists/${list.id}`);
    }
  };

  const handleCopyList = async (list: ShoppingList) => {
    const byAisle = new Map<string, ShoppingListItem[]>();
    for (const item of list.items) {
      if (item.checked) continue;
      const aisle = normalizeAisle(item.aisle);
      const arr = byAisle.get(aisle) || [];
      arr.push(item);
      byAisle.set(aisle, arr);
    }
    const lines: string[] = [`🛒 ${list.title}`, ''];
    for (const aisle of AISLES) {
      const items = byAisle.get(aisle);
      if (!items?.length) continue;
      lines.push(`— ${AISLE_ICONS[aisle] || '•'} ${aisle} —`);
      for (const item of items) {
        lines.push(`☐ ${item.name} (${formatShoppingItemAmount(item)})`);
      }
      lines.push('');
    }
    await navigator.clipboard.writeText(lines.join('\n').trim());
    onNotify('Remaining shopping list copied to clipboard!');
  };

  const handleShareListLink = async (list: ShoppingList) => {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'recipes');
    url.searchParams.set('list', list.id);
    await navigator.clipboard.writeText(url.toString());
    onNotify('Direct link to this shared list copied!');
  };

  const requestDeleteList = (list: ShoppingList) => {
    setConfirmState({
      title: 'Delete Shopping List',
      actionDescription: 'Permanently delete this shared grocery list for all family members.',
      targetLabel: list.title,
      itemCount: list.items.length,
      confirmLabel: 'Delete List',
      destructive: true,
      onConfirm: async () => {
        try {
          await deleteDoc(doc(db, 'shoppingLists', list.id));
          if (activeListId === list.id) setActiveListId(null);
          onNotify(`Deleted "${list.title}".`);
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, `shoppingLists/${list.id}`);
        }
      },
    });
  };

  const resetRecipeForm = () => {
    setEditingRecipe(null);
    setFormTitle('');
    setFormEmoji('🍲');
    setFormCategory('Dinner');
    setFormPrepTime('25 min');
    setFormServings(2);
    setFormHealthRating(4);
    setFormHealthNote('');
    setFormDescription('');
    setFormIngredients([{ name: '', amount: '100', unit: 'g', aisle: 'Vegetables' }]);
    setFormSteps(['']);
    setFormPhotoFile(null);
  };

  const openAddRecipeModal = () => {
    resetRecipeForm();
    setShowAddRecipe(true);
  };

  const openEditRecipeModal = (recipe: Recipe) => {
    setEditingRecipe(recipe);
    setFormTitle(recipe.title || '');
    setFormEmoji(recipe.emoji || '🍲');
    setFormCategory(recipe.category || 'Dinner');
    setFormPrepTime(recipe.prepTime || '25 min');
    setFormServings(recipe.servings || 2);
    setFormHealthRating(recipe.healthRating || 4);
    setFormHealthNote(recipe.healthNote || '');
    setFormDescription(recipe.description || '');
    setFormIngredients(
      recipe.ingredients.length
        ? recipe.ingredients.map((i) => ({
            name: i.name,
            amount: String(i.amount ?? 1),
            unit: i.unit || '',
            aisle: normalizeAisle(i.aisle),
          }))
        : [{ name: '', amount: '100', unit: 'g', aisle: 'Vegetables' }]
    );
    setFormSteps(recipe.steps.length ? [...recipe.steps] : ['']);
    setFormPhotoFile(null);
    setShowAddRecipe(true);
  };

  const closeRecipeForm = () => {
    setShowAddRecipe(false);
    setEditingRecipe(null);
    setFormPhotoFile(null);
  };

  const moveFormStep = (idx: number, delta: -1 | 1) => {
    setFormSteps((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const saveRecipeRecord = async (driveImageId?: string) => {
    const isEditing = Boolean(editingRecipe);
    const id = editingRecipe
      ? editingRecipe.id
      : `${slugify(formTitle)}-${Date.now().toString(36).slice(-4)}`;
    const now = new Date().toISOString();
    const cleanIngredients: Ingredient[] = formIngredients
      .filter((i) => i.name.trim())
      .slice(0, 60)
      .map((i) => {
        const parsed = Number(i.amount);
        return {
          name: i.name.trim(),
          amount: Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
          unit: i.unit.trim() || 'pcs',
          aisle: normalizeAisle(i.aisle),
        };
      });
    const cleanSteps = formSteps
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 40);

    const resolvedDriveImageId = driveImageId || editingRecipe?.driveImageId;

    // Preserve immutable fields (id, createdBy, createdAt) on update for Firestore rules
    const recipeDoc: Recipe = {
      id,
      title: formTitle.trim().slice(0, 140),
      emoji: (formEmoji.trim() || '🍲').slice(0, 16),
      category: formCategory.slice(0, 40),
      prepTime: (formPrepTime.trim() || '25 min').slice(0, 40),
      servings: Math.min(50, Math.max(1, Number(formServings) || 2)),
      healthRating: Math.min(5, Math.max(1, Number(formHealthRating) || 4)),
      healthNote: (
        formHealthNote.trim() || getHealthMeta(Math.min(5, Math.max(1, Number(formHealthRating) || 4))).defaultNote
      ).slice(0, 240),
      description: (formDescription.trim() || 'Family recipe').slice(0, 400),
      ingredients: cleanIngredients.length
        ? cleanIngredients
        : [{ name: 'Main ingredient', amount: 1, unit: 'pcs', aisle: DEFAULT_AISLE }],
      steps: cleanSteps.length ? cleanSteps : ['Prepare and enjoy!'],
      ...(editingRecipe?.image ? { image: editingRecipe.image } : {}),
      ...(resolvedDriveImageId ? { driveImageId: resolvedDriveImageId } : {}),
      createdBy: editingRecipe?.createdBy || member.uid,
      ...(editingRecipe?.createdByName
        ? { createdByName: editingRecipe.createdByName }
        : !isEditing
          ? { createdByName: member.displayName || member.email }
          : {}),
      ...(editingRecipe?.createdAt
        ? { createdAt: editingRecipe.createdAt }
        : !isEditing
          ? { createdAt: now }
          : {}),
      updatedAt: now,
    };

    try {
      await setDoc(doc(db, 'recipes', id), recipeDoc);
      if (viewingRecipe?.id === id) {
        setViewingRecipe(recipeDoc);
      }
      setShowAddRecipe(false);
      resetRecipeForm();
      onNotify(
        isEditing ? `Saved changes to "${recipeDoc.title}"!` : `Added recipe "${recipeDoc.title}"!`
      );
    } catch (err) {
      handleFirestoreError(
        err,
        isEditing ? OperationType.UPDATE : OperationType.CREATE,
        `recipes/${id}`
      );
    }
  };

  const handleSubmitRecipe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formTitle.trim()) return;

    if (formPhotoFile && driveConnected && recipesImagesFolderId) {
      setConfirmState({
        title: 'Upload Recipe Photo to Drive',
        actionDescription: 'Upload photo to your shared family-hub Recipes/images Drive folder and save recipe.',
        targetLabel: formPhotoFile.name,
        itemCount: 1,
        confirmLabel: editingRecipe ? 'Upload & Save Changes' : 'Upload & Save Recipe',
        onConfirm: async () => {
          setSavingRecipe(true);
          try {
            const uploaded = await uploadFileToDrive(recipesImagesFolderId, formPhotoFile);
            await saveRecipeRecord(uploaded.id);
          } finally {
            setSavingRecipe(false);
          }
        },
      });
      return;
    }

    setSavingRecipe(true);
    try {
      await saveRecipeRecord();
    } finally {
      setSavingRecipe(false);
    }
  };

  const requestDeleteRecipe = (recipe: Recipe) => {
    setConfirmState({
      title: 'Delete Recipe',
      actionDescription: 'Remove this recipe from Family Hub for everyone.',
      targetLabel: recipe.title,
      itemCount: 1,
      confirmLabel: 'Delete Recipe',
      destructive: true,
      onConfirm: async () => {
        try {
          await deleteDoc(doc(db, 'recipes', recipe.id));
          setViewingRecipe(null);
          setSelectedRecipeIds((prev) => prev.filter((x) => x !== recipe.id));
          onNotify(`Deleted "${recipe.title}".`);
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, `recipes/${recipe.id}`);
        }
      },
    });
  };

  const handleAddStapleToBase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stapleName.trim()) return;
    const targetId = newStapleTargetBaseId || bases[0]?.id;
    const target = bases.find((b) => b.id === targetId);
    if (!target) return;

    const updatedItems: Ingredient[] = [
      ...target.items,
      {
        name: stapleName.trim(),
        amount: Number(stapleAmount) || 1,
        unit: stapleUnit.trim() || 'pcs',
        aisle: stapleAisle,
      },
    ];
    try {
      await updateDoc(doc(db, 'groceryBases', target.id), {
        items: updatedItems,
        updatedAt: new Date().toISOString(),
      });
      setStapleName('');
      onNotify(`Added "${stapleName.trim()}" to ${target.name}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `groceryBases/${target.id}`);
    }
  };

  const handleRemoveStapleFromBase = async (base: GroceryBase, index: number) => {
    const updatedItems = base.items.filter((_, idx) => idx !== index);
    try {
      await updateDoc(doc(db, 'groceryBases', base.id), {
        items: updatedItems,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `groceryBases/${base.id}`);
    }
  };

  const handleAdjustBaseItemAmount = async (base: GroceryBase, index: number, direction: -1 | 1) => {
    const targetItem = base.items[index];
    if (!targetItem) return;
    const unitLower = (targetItem.unit || '').toLowerCase();
    const step = unitLower === 'g' || unitLower === 'ml' ? 50 : 1;
    const nextAmount = Math.round((Number(targetItem.amount) + direction * step) * 100) / 100;
    if (nextAmount <= 0) {
      await handleRemoveStapleFromBase(base, index);
      return;
    }
    const updatedItems = base.items.map((item, idx) =>
      idx === index ? { ...item, amount: nextAmount } : item
    );
    try {
      await updateDoc(doc(db, 'groceryBases', base.id), {
        items: updatedItems,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `groceryBases/${base.id}`);
    }
  };

  const openAddBaseModal = () => {
    setEditingBase(null);
    setBaseFormName('');
    setBaseFormEmoji('🧺');
    setBaseFormDesc('');
    setBaseFormEnabledDefault(false);
    setBaseFormItems([{ name: '', amount: '1', unit: 'pcs', aisle: DEFAULT_AISLE }]);
    setShowBaseForm(true);
  };

  const openEditBaseModal = (base: GroceryBase) => {
    setEditingBase(base);
    setBaseFormName(base.name || '');
    setBaseFormEmoji(base.emoji || '🧺');
    setBaseFormDesc(base.description || '');
    setBaseFormEnabledDefault(Boolean(base.enabledByDefault));
    setBaseFormItems(
      base.items.length
        ? base.items.map((i) => ({
            name: i.name,
            amount: String(i.amount ?? 1),
            unit: i.unit || 'pcs',
            aisle: normalizeAisle(i.aisle),
          }))
        : [{ name: '', amount: '1', unit: 'pcs', aisle: DEFAULT_AISLE }]
    );
    setShowBaseForm(true);
  };

  const closeBaseForm = () => {
    setShowBaseForm(false);
    setEditingBase(null);
  };

  const handleSaveBase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!baseFormName.trim()) return;
    setSavingBase(true);
    const isEditing = Boolean(editingBase);
    const id = editingBase
      ? editingBase.id
      : `${slugify(baseFormName)}-${Date.now().toString(36).slice(-4)}`;
    const cleanItems: Ingredient[] = baseFormItems
      .filter((i) => i.name.trim())
      .slice(0, 100)
      .map((i) => {
        const parsed = Number(i.amount);
        return {
          name: i.name.trim(),
          amount: Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
          unit: i.unit.trim() || 'pcs',
          aisle: normalizeAisle(i.aisle),
        };
      });

    // Preserve immutable id & createdBy on update per firestore.rules
    const baseDoc: GroceryBase = {
      id,
      name: baseFormName.trim().slice(0, 100),
      emoji: (baseFormEmoji.trim() || '🧺').slice(0, 16),
      description: (baseFormDesc.trim() || 'Shared family grocery staples').slice(0, 240),
      enabledByDefault: baseFormEnabledDefault,
      items: cleanItems,
      createdBy: editingBase?.createdBy || member.uid,
      updatedAt: new Date().toISOString(),
    };

    try {
      await setDoc(doc(db, 'groceryBases', id), baseDoc);
      closeBaseForm();
      onNotify(
        isEditing ? `Saved changes to "${baseDoc.name}"!` : `Created grocery base "${baseDoc.name}"!`
      );
    } catch (err) {
      handleFirestoreError(
        err,
        isEditing ? OperationType.UPDATE : OperationType.CREATE,
        `groceryBases/${id}`
      );
    } finally {
      setSavingBase(false);
    }
  };

  const handleCreateBase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBaseName.trim()) return;
    const id = `${slugify(newBaseName)}-${Date.now().toString(36).slice(-4)}`;
    const newBase: GroceryBase = {
      id,
      name: newBaseName.trim().slice(0, 100),
      emoji: (newBaseEmoji.trim() || '🧺').slice(0, 16),
      description: (newBaseDesc.trim() || 'Shared family grocery staples').slice(0, 240),
      enabledByDefault: false,
      items: [],
      createdBy: member.uid,
      updatedAt: new Date().toISOString(),
    };
    try {
      await setDoc(doc(db, 'groceryBases', id), newBase);
      setNewBaseName('');
      setNewBaseDesc('');
      onNotify(`Created grocery base "${newBase.name}".`);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `groceryBases/${id}`);
    }
  };

  const requestDeleteBase = (base: GroceryBase) => {
    setConfirmState({
      title: 'Delete Grocery Base',
      actionDescription: 'Remove this grocery staple group for all family members.',
      targetLabel: base.name,
      itemCount: base.items.length,
      confirmLabel: 'Delete Base',
      destructive: true,
      onConfirm: async () => {
        try {
          await deleteDoc(doc(db, 'groceryBases', base.id));
          onNotify(`Deleted base "${base.name}".`);
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, `groceryBases/${base.id}`);
        }
      },
    });
  };

  const runConfirm = async () => {
    if (!confirmState) return;
    setConfirmBusy(true);
    try {
      await confirmState.onConfirm();
      setConfirmState(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  // Group current shopping list items by aisle in supermarket walking order
  const groupedListItems = useMemo(() => {
    if (!currentList) return [];
    const groups: { aisle: string; items: ShoppingListItem[] }[] = [];
    for (const aisle of AISLES) {
      const items = currentList.items.filter((i) => normalizeAisle(i.aisle) === aisle);
      if (items.length > 0) groups.push({ aisle, items });
    }
    const known = new Set<string>(AISLES);
    const other = currentList.items.filter((i) => !known.has(normalizeAisle(i.aisle)));
    if (other.length > 0) groups.push({ aisle: 'Other', items: other });
    return groups;
  }, [currentList]);

  const boughtCount = currentList ? currentList.items.filter((i) => i.checked).length : 0;
  const totalListCount = currentList ? currentList.items.length : 0;

  return (
    <div className="space-y-5">
      {/* Sub-navigation + actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-2xl border border-stone-200 bg-white p-1 shadow-2xs">
          <button
            type="button"
            onClick={() => setSubTab('recipes')}
            className={`flex min-h-[40px] items-center gap-2 rounded-xl px-4 text-sm font-semibold transition ${
              subTab === 'recipes'
                ? 'bg-[#1f6f54] text-white shadow-xs'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            <UtensilsCrossed className="h-4 w-4" />
            Recipes
            <span
              className={`rounded-full px-1.5 py-0.5 text-xs ${
                subTab === 'recipes' ? 'bg-white/20 text-white' : 'bg-stone-100 text-stone-600'
              }`}
            >
              {recipes.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('bases')}
            className={`flex min-h-[40px] items-center gap-2 rounded-xl px-4 text-sm font-semibold transition ${
              subTab === 'bases'
                ? 'bg-[#1f6f54] text-white shadow-xs'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            <Package className="h-4 w-4" />
            Bases
            <span
              className={`rounded-full px-1.5 py-0.5 text-xs ${
                subTab === 'bases' ? 'bg-white/20 text-white' : 'bg-stone-100 text-stone-600'
              }`}
            >
              {enabledBases.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('lists')}
            className={`flex min-h-[40px] items-center gap-2 rounded-xl px-4 text-sm font-semibold transition ${
              subTab === 'lists'
                ? 'bg-[#1f6f54] text-white shadow-xs'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            <ListChecks className="h-4 w-4" />
            Shared Lists
            <span
              className={`rounded-full px-1.5 py-0.5 text-xs ${
                subTab === 'lists' ? 'bg-white/20 text-white' : 'bg-stone-100 text-stone-600'
              }`}
            >
              {shoppingLists.length}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {driveConnected ? (
            <button
              type="button"
              onClick={() => onSyncFromDrive()}
              disabled={syncingDrive}
              className="flex min-h-[44px] items-center gap-2 rounded-xl border border-stone-200 bg-white px-3.5 text-sm font-medium text-stone-700 transition hover:bg-stone-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${syncingDrive ? 'animate-spin' : ''}`} />
              Sync from Drive
            </button>
          ) : (
            <button
              type="button"
              onClick={onReconnectDrive}
              className="flex min-h-[44px] items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-sm font-medium text-emerald-800 transition hover:bg-emerald-100"
            >
              <RefreshCw className="h-4 w-4" />
              Reconnect Drive for Photos
            </button>
          )}
          <button
            type="button"
            onClick={openAddRecipeModal}
            className="flex min-h-[44px] items-center gap-2 rounded-xl bg-[#1f6f54] px-4 text-sm font-semibold text-white shadow-xs transition hover:bg-[#175741]"
          >
            <Plus className="h-4 w-4" />
            Add Recipe
          </button>
        </div>
      </div>

      {/* RECIPES SUB-TAB */}
      {subTab === 'recipes' && (
        <div className="space-y-4">
          {/* Search & Filters */}
          <div className="rounded-2xl border border-stone-200/80 bg-white p-4 shadow-2xs">
            <div className="flex flex-col gap-3 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-stone-400" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search recipes or ingredients..."
                  className="min-h-[44px] w-full rounded-xl border border-stone-200 bg-stone-50/70 pr-4 pl-10 text-sm text-stone-900 placeholder:text-stone-400 focus:border-[#1f6f54] focus:bg-white focus:outline-none"
                />
              </div>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                aria-label="Sort recipes"
                className="min-h-[44px] rounded-xl border border-stone-200 bg-stone-50/70 px-3.5 text-sm font-medium text-stone-700 focus:border-[#1f6f54] focus:bg-white focus:outline-none"
              >
                <option value="default">Sort: Featured</option>
                <option value="health-desc">🌿 Healthiest first</option>
                <option value="time-asc">⏱ Quickest first</option>
              </select>
            </div>

            <div className="no-scrollbar mt-3 flex items-center gap-2 overflow-x-auto pb-1">
              {['All', ...RECIPE_CATEGORIES].map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={`min-h-[36px] shrink-0 rounded-full px-3.5 text-xs font-semibold transition ${
                    category === cat
                      ? 'bg-stone-900 text-white'
                      : 'border border-stone-200 bg-white text-stone-600 hover:bg-stone-100'
                  }`}
                >
                  {cat}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setHealthyOnly((v) => !v)}
                className={`flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition ${
                  healthyOnly
                    ? 'bg-emerald-700 text-white'
                    : 'border border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100'
                }`}
              >
                <Leaf className="h-3.5 w-3.5" />
                Healthy (4–5/5)
              </button>
            </div>
          </div>

          {/* Selection Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200/80 bg-emerald-50/70 px-4 py-3">
            <div className="text-sm text-emerald-950">
              <strong className="font-semibold">
                {selectedRecipeIds.length} recipe{selectedRecipeIds.length === 1 ? '' : 's'} selected
              </strong>
              <span className="ml-2 text-emerald-800">
                + {enabledBases.length} grocery base{enabledBases.length === 1 ? '' : 's'} active
              </span>
            </div>
            <div className="flex items-center gap-2">
              {selectedRecipeIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedRecipeIds([])}
                  className="min-h-[40px] rounded-xl px-3 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={openCreateListModal}
                className="flex min-h-[42px] items-center gap-2 rounded-xl bg-[#1f6f54] px-4 text-sm font-semibold text-white shadow-xs transition hover:bg-[#175741]"
              >
                <ShoppingCart className="h-4 w-4" />
                Create Shared List
              </button>
            </div>
          </div>

          {/* Recipes Grid */}
          {filteredRecipes.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center">
              <p className="text-base font-semibold text-stone-800">No recipes found</p>
              <p className="mt-1 text-sm text-stone-500">
                {recipes.length === 0
                  ? 'Tap "Sync from Drive" to import your recipes from family-hub/Recipes, or add a new recipe.'
                  : 'Try clearing your search or category filter.'}
              </p>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filteredRecipes.map((recipe) => {
                const selected = selectedRecipeIds.includes(recipe.id);
                const hm = getHealthMeta(recipe.healthRating, recipe.healthNote);
                return (
                  <article
                    key={recipe.id}
                    className={`group flex flex-col overflow-hidden rounded-2xl border bg-white transition ${
                      selected
                        ? 'border-[#1f6f54] ring-2 ring-[#1f6f54]/20'
                        : 'border-stone-200/90 hover:border-stone-300 hover:shadow-md'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setViewingRecipe(recipe)}
                      className="relative block aspect-[16/10] w-full overflow-hidden bg-stone-100 text-left"
                    >
                      <DriveImage
                        fileId={recipe.driveImageId}
                        alt={recipe.title}
                        fallbackEmoji={recipe.emoji || '🍲'}
                        className="h-full w-full transition duration-300 group-hover:scale-[1.03]"
                        driveConnected={driveConnected}
                      />
                      <div className="absolute top-3 right-3 left-3 flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full bg-white/95 px-2.5 py-1 text-xs font-semibold text-stone-800 shadow-xs backdrop-blur-xs">
                          {recipe.category}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-1 text-xs font-semibold text-white shadow-xs ${hm.badgeClass}`}
                        >
                          {hm.emoji} {recipe.healthRating}/5 · {hm.shortLabel}
                        </span>
                      </div>
                    </button>

                    <div className="flex flex-1 flex-col p-4">
                      <button
                        type="button"
                        onClick={() => setViewingRecipe(recipe)}
                        className="text-left"
                      >
                        <h3 className="line-clamp-1 text-base font-bold text-stone-900">
                          {recipe.emoji} {recipe.title}
                        </h3>
                        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-stone-600">
                          {recipe.description}
                        </p>
                      </button>

                      <div className="mt-3 flex items-center gap-3 text-xs text-stone-500">
                        <span className="flex items-center gap-1">
                          <Clock className="h-3.5 w-3.5" />
                          {recipe.prepTime}
                        </span>
                        <span className="flex items-center gap-1">
                          <Users className="h-3.5 w-3.5" />
                          {getServingsFor(recipe)} serv.
                        </span>
                        <span>{recipe.ingredients.length} ingr.</span>
                      </div>

                      <div className="mt-4 flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => toggleRecipeSelect(recipe.id)}
                          className={`flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition ${
                            selected
                              ? 'bg-[#1f6f54] text-white'
                              : 'border border-stone-200 bg-stone-50 text-stone-800 hover:bg-stone-100'
                          }`}
                        >
                          {selected ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                          {selected ? 'Selected' : 'Add to List'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditRecipeModal(recipe)}
                          aria-label={`Edit ${recipe.title}`}
                          title="Edit recipe"
                          className="flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl border border-stone-200 text-stone-600 hover:bg-stone-100 hover:text-stone-900"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setViewingRecipe(recipe)}
                          className="min-h-[42px] rounded-xl border border-stone-200 px-3 text-xs font-semibold text-stone-700 hover:bg-stone-100"
                        >
                          View
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* BASES SUB-TAB */}
      {subTab === 'bases' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-stone-900">Reusable Grocery Bases</h2>
              <p className="text-xs text-stone-500">
                Toggle which staple lists are included by default, adjust quantities inline, or edit any base.
              </p>
            </div>
            <button
              type="button"
              onClick={openAddBaseModal}
              className="flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#1f6f54] px-4 text-sm font-semibold text-white shadow-xs transition hover:bg-[#175741]"
            >
              <Plus className="h-4 w-4" />
              New Base
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {bases.map((base) => {
              const enabled = isBaseEnabled(base);
              return (
                <div
                  key={base.id}
                  className={`rounded-2xl border bg-white p-5 transition ${
                    enabled ? 'border-emerald-300 ring-1 ring-emerald-200' : 'border-stone-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-base font-bold text-stone-900">
                        {base.emoji} {base.name}
                      </h3>
                      <p className="mt-0.5 text-xs text-stone-500">{base.description}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setActiveBaseIds((prev) => ({ ...prev, [base.id]: !enabled }))
                        }
                        className={`min-h-[38px] rounded-xl px-3 text-xs font-semibold transition ${
                          enabled
                            ? 'bg-[#1f6f54] text-white'
                            : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
                        }`}
                      >
                        {enabled ? 'Included' : 'Off'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditBaseModal(base)}
                        aria-label={`Edit ${base.name}`}
                        title="Edit base & items"
                        className="flex h-[38px] w-[38px] items-center justify-center rounded-xl border border-stone-200 text-stone-600 hover:bg-stone-100 hover:text-stone-900"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDeleteBase(base)}
                        aria-label={`Delete ${base.name}`}
                        title="Delete base"
                        className="flex h-[38px] w-[38px] items-center justify-center rounded-xl text-stone-400 hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <ul className="mt-3 divide-y divide-stone-100">
                    {base.items.length === 0 ? (
                      <li className="py-2 text-xs text-stone-400">No items yet — click Edit to add items.</li>
                    ) : (
                      base.items.map((item, idx) => (
                        <li
                          key={`${item.name}-${idx}`}
                          className="flex items-center justify-between gap-2 py-2 text-sm"
                        >
                          <div className="min-w-0">
                            <span className="font-medium text-stone-800">{item.name}</span>
                            <span className="ml-2 text-xs text-stone-500">
                              {formatAmount(item.amount, item.unit)} · {item.aisle}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleAdjustBaseItemAmount(base, idx, -1)}
                              aria-label={`Decrease ${item.name}`}
                              className="flex h-7 w-7 items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-xs font-bold text-stone-700 hover:bg-stone-100"
                            >
                              −
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAdjustBaseItemAmount(base, idx, 1)}
                              aria-label={`Increase ${item.name}`}
                              className="flex h-7 w-7 items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-xs font-bold text-stone-700 hover:bg-stone-100"
                            >
                              +
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveStapleFromBase(base, idx)}
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-stone-400 hover:bg-red-50 hover:text-red-600"
                              aria-label={`Remove ${item.name}`}
                              title="Remove item"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              );
            })}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Add Staple to Existing Base */}
            {bases.length > 0 && (
              <form
                onSubmit={handleAddStapleToBase}
                className="rounded-2xl border border-stone-200 bg-white p-5"
              >
                <h3 className="text-sm font-bold text-stone-900">Add Staple Item</h3>
                <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                  <select
                    value={newStapleTargetBaseId || bases[0]?.id}
                    onChange={(e) => setNewStapleTargetBaseId(e.target.value)}
                    className="min-h-[44px] rounded-xl border border-stone-200 bg-stone-50 px-3 text-sm sm:col-span-2"
                  >
                    {bases.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.emoji} {b.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    value={stapleName}
                    onChange={(e) => setStapleName(e.target.value)}
                    placeholder="Item (e.g. Sparkling water)"
                    className="min-h-[44px] rounded-xl border border-stone-200 px-3 text-sm sm:col-span-2"
                  />
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={stapleAmount}
                    onChange={(e) => setStapleAmount(e.target.value)}
                    placeholder="Qty"
                    className="min-h-[44px] rounded-xl border border-stone-200 px-3 text-sm"
                  />
                  <input
                    type="text"
                    value={stapleUnit}
                    onChange={(e) => setStapleUnit(e.target.value)}
                    placeholder="Unit (pcs, g, L)"
                    className="min-h-[44px] rounded-xl border border-stone-200 px-3 text-sm"
                  />
                  <select
                    value={stapleAisle}
                    onChange={(e) => setStapleAisle(e.target.value)}
                    className="min-h-[44px] rounded-xl border border-stone-200 bg-stone-50 px-3 text-sm"
                  >
                    {AISLES.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    className="min-h-[44px] rounded-xl bg-[#1f6f54] px-4 text-sm font-semibold text-white hover:bg-[#175741]"
                  >
                    Add Staple
                  </button>
                </div>
              </form>
            )}

            {/* Create New Base Group */}
            <form
              onSubmit={handleCreateBase}
              className="rounded-2xl border border-stone-200 bg-white p-5"
            >
              <h3 className="text-sm font-bold text-stone-900">Create New Grocery Base</h3>
              <div className="mt-3 grid gap-2.5 sm:grid-cols-4">
                <input
                  type="text"
                  value={newBaseEmoji}
                  onChange={(e) => setNewBaseEmoji(e.target.value)}
                  maxLength={4}
                  placeholder="🧺"
                  className="min-h-[44px] rounded-xl border border-stone-200 px-3 text-center text-sm"
                />
                <input
                  type="text"
                  required
                  value={newBaseName}
                  onChange={(e) => setNewBaseName(e.target.value)}
                  placeholder="Base name (e.g. Ski Trip Cabin)"
                  className="min-h-[44px] rounded-xl border border-stone-200 px-3 text-sm sm:col-span-3"
                />
                <input
                  type="text"
                  value={newBaseDesc}
                  onChange={(e) => setNewBaseDesc(e.target.value)}
                  placeholder="Short description..."
                  className="min-h-[44px] rounded-xl border border-stone-200 px-3 text-sm sm:col-span-4"
                />
                <button
                  type="submit"
                  className="min-h-[44px] rounded-xl bg-stone-900 px-4 text-sm font-semibold text-white hover:bg-stone-800 sm:col-span-4"
                >
                  Create Base Group
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SHARED LISTS SUB-TAB */}
      {subTab === 'lists' && (
        <div className="grid gap-5 lg:grid-cols-[280px_1fr]">
          {/* Sidebar of saved family shopping lists */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold tracking-wider text-stone-500 uppercase">
                Family Lists ({shoppingLists.length})
              </h3>
              <button
                type="button"
                onClick={openCreateListModal}
                className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-[#1f6f54] hover:bg-emerald-50"
              >
                <Plus className="h-3.5 w-3.5" />
                New
              </button>
            </div>
            {shoppingLists.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-6 text-center text-xs text-stone-500">
                No shared grocery lists yet. Pick recipes or bases and tap Create Shared List!
              </div>
            ) : (
              shoppingLists.map((list) => {
                const done = list.items.filter((i) => i.checked).length;
                const isActive = currentList?.id === list.id;
                return (
                  <button
                    key={list.id}
                    type="button"
                    onClick={() => setActiveListId(list.id)}
                    className={`w-full rounded-2xl border p-3.5 text-left transition ${
                      isActive
                        ? 'border-[#1f6f54] bg-emerald-50/70 shadow-2xs'
                        : 'border-stone-200 bg-white hover:border-stone-300'
                    }`}
                  >
                    <p className="font-semibold text-stone-900">{list.title}</p>
                    <p className="mt-1 text-xs text-stone-500">
                      {done} / {list.items.length} bought · by {list.createdByName}
                    </p>
                  </button>
                );
              })
            )}
          </div>

          {/* Active Shopping List Detail */}
          <div>
            {!currentList ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-10 text-center">
                <p className="text-base font-semibold text-stone-800">Select or create a list</p>
                <p className="mt-1 text-sm text-stone-500">
                  Everyone in the family sees checkmarks update live while shopping.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="rounded-2xl border border-stone-200 bg-white p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-xl font-bold text-stone-900">{currentList.title}</h2>
                      <p className="mt-0.5 text-xs text-stone-500">
                        Shared live · Created by {currentList.createdByName}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {currentList.sources.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleRefreshShoppingList(currentList)}
                          title="Rebuild items from current recipes, bases, and merged units"
                          className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Refresh List
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleCopyList(currentList)}
                        className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-stone-200 px-3 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        Copy
                      </button>
                      <button
                        type="button"
                        onClick={() => handleShareListLink(currentList)}
                        className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-stone-200 px-3 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                      >
                        <Share2 className="h-3.5 w-3.5" />
                        Share Link
                      </button>
                      <button
                        type="button"
                        onClick={() => handleResetChecks(currentList)}
                        className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-stone-200 px-3 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Reset
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDeleteList(currentList)}
                        className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 text-xs font-semibold text-red-700 hover:bg-red-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
                    </div>
                  </div>

                  {/* Progress bar */}
                  <div className="mt-4">
                    <div className="flex items-center justify-between text-xs font-medium text-stone-600">
                      <span>Shopping progress</span>
                      <span>
                        {boughtCount} / {totalListCount} bought
                      </span>
                    </div>
                    <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-stone-100">
                      <div
                        className="h-full rounded-full bg-[#1f6f54] transition-all"
                        style={{
                          width: `${totalListCount ? Math.round((boughtCount / totalListCount) * 100) : 0}%`,
                        }}
                      />
                    </div>
                  </div>

                  {/* Source pills */}
                  {currentList.sources.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {currentList.sources.map((src, i) => (
                        <span
                          key={`${src}-${i}`}
                          className="rounded-full bg-stone-100 px-2.5 py-1 text-xs font-medium text-stone-700"
                        >
                          {src}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Quick extra item */}
                  <form onSubmit={handleAddExtraItem} className="mt-4 flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      value={extraItemName}
                      onChange={(e) => setExtraItemName(e.target.value)}
                      placeholder="Add quick extra item (e.g. Paper towels)..."
                      className="min-h-[44px] flex-1 rounded-xl border border-stone-200 px-3.5 text-sm"
                    />
                    <select
                      value={extraItemAisle}
                      onChange={(e) => setExtraItemAisle(e.target.value)}
                      className="min-h-[44px] rounded-xl border border-stone-200 bg-stone-50 px-3 text-sm"
                    >
                      {AISLES.map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </select>
                    <button
                      type="submit"
                      className="min-h-[44px] rounded-xl bg-[#1f6f54] px-4 text-sm font-semibold text-white hover:bg-[#175741]"
                    >
                      Add
                    </button>
                  </form>
                </div>

                {/* Grouped by Aisle */}
                <div className="space-y-3">
                  {groupedListItems.map(({ aisle, items }) => (
                    <div key={aisle} className="rounded-2xl border border-stone-200 bg-white p-4">
                      <h4 className="mb-2 flex items-center gap-1.5 text-xs font-bold tracking-wider text-stone-600 uppercase">
                        <span>{AISLE_ICONS[aisle] || '•'}</span>
                        <span>
                          {aisle} ({items.filter((i) => !i.checked).length}/{items.length})
                        </span>
                      </h4>
                      <ul className="divide-y divide-stone-100">
                        {items.map((item) => (
                          <li key={item.key} className="flex items-center justify-between gap-2 py-2">
                            <button
                              type="button"
                              onClick={() => handleToggleListItem(currentList, item.key)}
                              className="flex min-h-[40px] min-w-0 flex-1 items-center gap-3 text-left"
                            >
                              <span
                                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border transition ${
                                  item.checked
                                    ? 'border-[#1f6f54] bg-[#1f6f54] text-white'
                                    : 'border-stone-300 bg-white'
                                }`}
                              >
                                {item.checked && <Check className="h-4 w-4" />}
                              </span>
                              <span
                                className={`min-w-0 ${item.checked ? 'text-stone-400 line-through' : 'text-stone-900'}`}
                              >
                                <span className="flex flex-wrap items-baseline gap-x-2">
                                  <span className="font-medium">{item.name}</span>
                                  <span className="text-xs text-stone-500">
                                    {formatShoppingItemAmount(item)}
                                  </span>
                                </span>
                                {item.sources && item.sources.length > 0 && (
                                  <span className="mt-0.5 block truncate text-[11px] font-normal text-stone-400">
                                    {item.sources.length <= 3
                                      ? item.sources.join(' · ')
                                      : `${item.sources.slice(0, 2).join(' · ')} +${item.sources.length - 2} more`}
                                  </span>
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveListItem(currentList, item.key)}
                              aria-label={`Remove ${item.name}`}
                              className="flex h-9 w-9 items-center justify-center rounded-lg text-stone-400 hover:bg-red-50 hover:text-red-600"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* RECIPE DETAIL MODAL */}
      {activeViewingRecipe && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
            <div className="relative h-52 w-full shrink-0 bg-stone-100">
              <DriveImage
                fileId={activeViewingRecipe.driveImageId}
                alt={activeViewingRecipe.title}
                fallbackEmoji={activeViewingRecipe.emoji || '🍲'}
                className="h-full w-full"
                driveConnected={driveConnected}
              />
              <button
                type="button"
                onClick={() => setViewingRecipe(null)}
                aria-label="Close recipe"
                className="absolute top-3 right-3 flex h-10 w-10 items-center justify-center rounded-full bg-white/95 text-stone-800 shadow-md hover:bg-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6">
              {(() => {
                const hm = getHealthMeta(activeViewingRecipe.healthRating, activeViewingRecipe.healthNote);
                return (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-stone-100 px-3 py-1 text-xs font-semibold text-stone-700">
                        {activeViewingRecipe.category}
                      </span>
                      <span className={`rounded-full px-3 py-1 text-xs font-semibold ${hm.softClass}`}>
                        {hm.emoji} {activeViewingRecipe.healthRating}/5 — {hm.shortLabel}
                      </span>
                      <span className="text-xs text-stone-500">⏱ {activeViewingRecipe.prepTime}</span>
                    </div>

                    <h2 className="mt-2 text-2xl font-bold text-stone-900">
                      {activeViewingRecipe.emoji} {activeViewingRecipe.title}
                    </h2>
                    <p className="mt-1 text-sm text-stone-600">{activeViewingRecipe.description}</p>

                    <div className={`mt-3 rounded-xl px-3.5 py-2.5 text-xs font-medium ${hm.softClass}`}>
                      {hm.emoji} {activeViewingRecipe.healthNote || hm.defaultNote}
                    </div>
                  </>
                );
              })()}

              {/* Servings Scaler */}
              <div className="mt-5 flex items-center justify-between rounded-xl border border-stone-200 bg-stone-50 px-4 py-2.5">
                <span className="text-sm font-semibold text-stone-800">Servings</span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      setRecipeServings((prev) => ({
                        ...prev,
                        [activeViewingRecipe.id]: Math.max(1, getServingsFor(activeViewingRecipe) - 1),
                      }))
                    }
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-stone-300 bg-white font-bold text-stone-800"
                  >
                    −
                  </button>
                  <strong className="min-w-[24px] text-center text-base">
                    {getServingsFor(activeViewingRecipe)}
                  </strong>
                  <button
                    type="button"
                    onClick={() =>
                      setRecipeServings((prev) => ({
                        ...prev,
                        [activeViewingRecipe.id]: getServingsFor(activeViewingRecipe) + 1,
                      }))
                    }
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-stone-300 bg-white font-bold text-stone-800"
                  >
                    +
                  </button>
                </div>
              </div>

              {/* Ingredients */}
              <h3 className="mt-5 text-sm font-bold tracking-wider text-stone-500 uppercase">
                Ingredients
              </h3>
              <ul className="mt-2 divide-y divide-stone-100">
                {activeViewingRecipe.ingredients.map((ing, i) => {
                  const scale =
                    getServingsFor(activeViewingRecipe) / Math.max(1, activeViewingRecipe.servings || 1);
                  return (
                    <li key={`${ing.name}-${i}`} className="flex items-center justify-between py-2 text-sm">
                      <span className="text-stone-800">{ing.name}</span>
                      <span className="font-semibold text-stone-900">
                        {formatAmount(ing.amount * scale, ing.unit)}
                      </span>
                    </li>
                  );
                })}
              </ul>

              {/* Steps */}
              <h3 className="mt-5 text-sm font-bold tracking-wider text-stone-500 uppercase">
                Preparation Steps
              </h3>
              <ol className="mt-2 space-y-2.5 text-sm leading-relaxed text-stone-700">
                {activeViewingRecipe.steps.map((step, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-bold text-emerald-800">
                      {i + 1}
                    </span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 p-4">
              <button
                type="button"
                onClick={() => requestDeleteRecipe(activeViewingRecipe)}
                className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3.5 text-sm font-semibold text-red-600 hover:bg-red-50"
              >
                <Trash2 className="h-4 w-4" />
                Delete
              </button>
              <button
                type="button"
                onClick={() => openEditRecipeModal(activeViewingRecipe)}
                className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 text-sm font-semibold text-stone-800 hover:bg-stone-100"
              >
                <Pencil className="h-4 w-4" />
                Edit
              </button>
              <button
                type="button"
                onClick={() => {
                  toggleRecipeSelect(activeViewingRecipe.id);
                  setViewingRecipe(null);
                }}
                className="min-h-[44px] flex-1 rounded-xl bg-[#1f6f54] px-4 text-sm font-semibold text-white hover:bg-[#175741]"
              >
                {selectedRecipeIds.includes(activeViewingRecipe.id)
                  ? 'Remove from Selection'
                  : 'Add to Shopping Selection'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADD / EDIT RECIPE MODAL */}
      {showAddRecipe && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSubmitRecipe}
            className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl"
          >
            <div className="flex items-center justify-between border-b border-stone-200 px-6 py-4">
              <h2 className="text-lg font-bold text-stone-900">
                {editingRecipe ? `Edit Recipe` : 'Add New Family Recipe'}
              </h2>
              <button
                type="button"
                onClick={closeRecipeForm}
                aria-label="Close recipe editor"
                className="flex h-10 w-10 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-6">
              <div className="grid gap-3 sm:grid-cols-6">
                <input
                  type="text"
                  value={formEmoji}
                  onChange={(e) => setFormEmoji(e.target.value)}
                  maxLength={4}
                  aria-label="Recipe emoji"
                  className="min-h-[44px] rounded-xl border border-stone-200 px-3 text-center text-lg"
                />
                <input
                  type="text"
                  required
                  maxLength={140}
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="Recipe title *"
                  className="min-h-[44px] rounded-xl border border-stone-200 px-3.5 text-sm sm:col-span-5"
                />
                <select
                  value={formCategory}
                  onChange={(e) => setFormCategory(e.target.value)}
                  aria-label="Category"
                  className="min-h-[44px] rounded-xl border border-stone-200 bg-stone-50 px-3 text-sm sm:col-span-2"
                >
                  {RECIPE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  maxLength={40}
                  value={formPrepTime}
                  onChange={(e) => setFormPrepTime(e.target.value)}
                  placeholder="Prep time (e.g. 25 min)"
                  className="min-h-[44px] rounded-xl border border-stone-200 px-3 text-sm sm:col-span-1"
                />
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={formServings}
                  onChange={(e) => setFormServings(Number(e.target.value))}
                  placeholder="Servings"
                  aria-label="Servings"
                  className="min-h-[44px] rounded-xl border border-stone-200 px-3 text-sm"
                />
                <select
                  value={formHealthRating}
                  onChange={(e) => setFormHealthRating(Number(e.target.value))}
                  aria-label="Health rating"
                  className="min-h-[44px] rounded-xl border border-stone-200 bg-stone-50 px-2 text-sm sm:col-span-2"
                >
                  {[5, 4, 3, 2, 1].map((n) => {
                    const hm = getHealthMeta(n);
                    return (
                      <option key={n} value={n}>
                        {hm.emoji} {n}/5 — {hm.shortLabel}
                      </option>
                    );
                  })}
                </select>
              </div>

              <input
                type="text"
                maxLength={400}
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                placeholder="Short 1-sentence description..."
                className="min-h-[44px] w-full rounded-xl border border-stone-200 px-3.5 text-sm"
              />
              <input
                type="text"
                maxLength={240}
                value={formHealthNote}
                onChange={(e) => setFormHealthNote(e.target.value)}
                placeholder="Funny health verdict (e.g. Cholesterol bomb — worth every bite)"
                className="min-h-[44px] w-full rounded-xl border border-stone-200 px-3.5 text-sm"
              />

              {/* Optional Photo Upload to Drive */}
              {driveConnected && recipesImagesFolderId && (
                <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50 p-3.5">
                  <label className="flex cursor-pointer items-center gap-3 text-sm text-stone-700">
                    <Upload className="h-4 w-4 shrink-0 text-[#1f6f54]" />
                    <span className="font-medium">
                      {formPhotoFile
                        ? formPhotoFile.name
                        : editingRecipe?.driveImageId
                          ? 'Replace recipe photo (optional — current photo kept if blank)'
                          : 'Optional: attach recipe photo (uploads to Drive)'}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => setFormPhotoFile(e.target.files?.[0] || null)}
                    />
                  </label>
                </div>
              )}

              {/* Interactive Ingredients Builder */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <label className="text-xs font-bold tracking-wider text-stone-500 uppercase">
                    Ingredients ({formIngredients.length})
                  </label>
                  <button
                    type="button"
                    disabled={formIngredients.length >= 60}
                    onClick={() =>
                      setFormIngredients((prev) => [
                        ...prev,
                        { name: '', amount: '1', unit: 'pcs', aisle: DEFAULT_AISLE },
                      ])
                    }
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-[#1f6f54] hover:bg-emerald-50 disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Ingredient
                  </button>
                </div>

                <div className="space-y-2">
                  {formIngredients.map((ing, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-12 items-center gap-1.5 rounded-xl border border-stone-100 bg-stone-50/70 p-2"
                    >
                      <input
                        type="text"
                        value={ing.name}
                        onChange={(e) =>
                          setFormIngredients((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row))
                          )
                        }
                        placeholder="Ingredient name"
                        aria-label={`Ingredient ${idx + 1} name`}
                        className="col-span-12 min-h-[40px] rounded-lg border border-stone-200 bg-white px-2.5 text-sm sm:col-span-5 sm:text-xs"
                      />
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={ing.amount}
                        onChange={(e) =>
                          setFormIngredients((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, amount: e.target.value } : row
                            )
                          )
                        }
                        placeholder="Qty"
                        aria-label={`Ingredient ${idx + 1} amount`}
                        className="col-span-3 min-h-[40px] rounded-lg border border-stone-200 bg-white px-2 text-sm sm:col-span-2 sm:text-xs"
                      />
                      <input
                        type="text"
                        value={ing.unit}
                        onChange={(e) =>
                          setFormIngredients((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, unit: e.target.value } : row))
                          )
                        }
                        placeholder="g / ml / pcs"
                        aria-label={`Ingredient ${idx + 1} unit`}
                        className="col-span-3 min-h-[40px] rounded-lg border border-stone-200 bg-white px-2 text-sm sm:col-span-2 sm:text-xs"
                      />
                      <select
                        value={ing.aisle}
                        onChange={(e) =>
                          setFormIngredients((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, aisle: e.target.value } : row))
                          )
                        }
                        aria-label={`Ingredient ${idx + 1} aisle`}
                        className="col-span-4 min-h-[40px] rounded-lg border border-stone-200 bg-white px-1.5 text-xs sm:col-span-2"
                      >
                        {AISLES.map((a) => (
                          <option key={a} value={a}>
                            {a}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          setFormIngredients((prev) =>
                            prev.length > 1
                              ? prev.filter((_, i) => i !== idx)
                              : [{ name: '', amount: '1', unit: 'pcs', aisle: DEFAULT_AISLE }]
                          )
                        }
                        aria-label={`Remove ingredient ${idx + 1}`}
                        title="Remove ingredient"
                        className="col-span-2 flex min-h-[40px] items-center justify-center rounded-lg text-stone-400 hover:bg-red-50 hover:text-red-600 sm:col-span-1"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={formIngredients.length >= 60}
                  onClick={() =>
                    setFormIngredients((prev) => [
                      ...prev,
                      { name: '', amount: '1', unit: 'pcs', aisle: DEFAULT_AISLE },
                    ])
                  }
                  className="mt-2 flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-stone-300 bg-white text-xs font-semibold text-[#1f6f54] transition hover:border-[#1f6f54] hover:bg-emerald-50/50 disabled:opacity-40"
                >
                  <Plus className="h-4 w-4" />
                  Add Ingredient
                </button>
              </div>

              {/* Interactive Preparation Steps Builder */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <label className="text-xs font-bold tracking-wider text-stone-500 uppercase">
                    Preparation Steps ({formSteps.length})
                  </label>
                  <button
                    type="button"
                    disabled={formSteps.length >= 40}
                    onClick={() => setFormSteps((prev) => [...prev, ''])}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-[#1f6f54] hover:bg-emerald-50 disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Step
                  </button>
                </div>

                <div className="space-y-2.5">
                  {formSteps.map((step, idx) => (
                    <div
                      key={idx}
                      className="flex items-start gap-2 rounded-xl border border-stone-200/80 bg-stone-50/70 p-2.5"
                    >
                      <span className="mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-bold text-emerald-800">
                        {idx + 1}
                      </span>
                      <textarea
                        rows={2}
                        value={step}
                        onChange={(e) =>
                          setFormSteps((prev) =>
                            prev.map((s, i) => (i === idx ? e.target.value : s))
                          )
                        }
                        placeholder={`Describe step ${idx + 1}...`}
                        aria-label={`Step ${idx + 1}`}
                        className="min-h-[44px] flex-1 resize-y rounded-lg border border-stone-200 bg-white p-2 text-sm text-stone-900 focus:border-[#1f6f54] focus:outline-none"
                      />
                      <div className="flex shrink-0 flex-col gap-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveFormStep(idx, -1)}
                          aria-label={`Move step ${idx + 1} up`}
                          title="Move up"
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-500 hover:bg-stone-100 disabled:opacity-30"
                        >
                          <ChevronUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === formSteps.length - 1}
                          onClick={() => moveFormStep(idx, 1)}
                          aria-label={`Move step ${idx + 1} down`}
                          title="Move down"
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-500 hover:bg-stone-100 disabled:opacity-30"
                        >
                          <ChevronDown className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setFormSteps((prev) =>
                              prev.length > 1 ? prev.filter((_, i) => i !== idx) : ['']
                            )
                          }
                          aria-label={`Remove step ${idx + 1}`}
                          title="Remove step"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-400 hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={formSteps.length >= 40}
                  onClick={() => setFormSteps((prev) => [...prev, ''])}
                  className="mt-2 flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-stone-300 bg-white text-xs font-semibold text-[#1f6f54] transition hover:border-[#1f6f54] hover:bg-emerald-50/50 disabled:opacity-40"
                >
                  <Plus className="h-4 w-4" />
                  Add New Step
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-stone-200 bg-stone-50 px-6 py-4">
              <button
                type="button"
                onClick={closeRecipeForm}
                className="min-h-[44px] rounded-xl border border-stone-200 bg-white px-4 text-sm font-medium text-stone-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingRecipe}
                className="min-h-[44px] rounded-xl bg-[#1f6f54] px-5 text-sm font-semibold text-white hover:bg-[#175741] disabled:opacity-50"
              >
                {savingRecipe
                  ? 'Saving...'
                  : editingRecipe
                    ? 'Save Changes'
                    : 'Save Recipe'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CREATE SHARED LIST MODAL */}
      {showCreateListModal && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleCreateShoppingList}
            className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-2xl"
          >
            <h3 className="text-lg font-bold text-stone-900">Create Shared Grocery List</h3>
            <p className="mt-1 text-xs text-stone-500">
              Combines {selectedRecipeIds.length} recipe(s) and {enabledBases.length} active base(s)
              into a live family checklist.
            </p>
            <input
              type="text"
              required
              value={newListTitle}
              onChange={(e) => setNewListTitle(e.target.value)}
              placeholder="List name (e.g. Weekend Lidl Run)"
              className="mt-4 min-h-[44px] w-full rounded-xl border border-stone-200 px-3.5 text-sm"
            />
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateListModal(false)}
                className="min-h-[44px] rounded-xl border border-stone-200 px-4 text-sm font-medium text-stone-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] rounded-xl bg-[#1f6f54] px-5 text-sm font-semibold text-white hover:bg-[#175741]"
              >
                Create List
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ADD / EDIT GROCERY BASE MODAL */}
      {showBaseForm && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveBase}
            className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl"
          >
            <div className="flex items-center justify-between border-b border-stone-200 px-6 py-4">
              <h2 className="text-lg font-bold text-stone-900">
                {editingBase ? `Edit Grocery Base` : 'New Grocery Base'}
              </h2>
              <button
                type="button"
                onClick={closeBaseForm}
                aria-label="Close base editor"
                className="flex h-10 w-10 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-6">
              <div className="grid gap-3 sm:grid-cols-6">
                <input
                  type="text"
                  value={baseFormEmoji}
                  onChange={(e) => setBaseFormEmoji(e.target.value)}
                  maxLength={4}
                  aria-label="Base emoji"
                  placeholder="🧺"
                  className="min-h-[44px] rounded-xl border border-stone-200 px-3 text-center text-lg"
                />
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={baseFormName}
                  onChange={(e) => setBaseFormName(e.target.value)}
                  placeholder="Base name (e.g. Weekly Groceries) *"
                  className="min-h-[44px] rounded-xl border border-stone-200 px-3.5 text-sm sm:col-span-5"
                />
              </div>

              <input
                type="text"
                maxLength={240}
                value={baseFormDesc}
                onChange={(e) => setBaseFormDesc(e.target.value)}
                placeholder="Short description..."
                className="min-h-[44px] w-full rounded-xl border border-stone-200 px-3.5 text-sm"
              />

              <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-stone-200 bg-stone-50/80 px-4 py-2.5 text-sm text-stone-800">
                <input
                  type="checkbox"
                  checked={baseFormEnabledDefault}
                  onChange={(e) => setBaseFormEnabledDefault(e.target.checked)}
                  className="h-4 w-4 accent-[#1f6f54]"
                />
                <span className="font-medium">Included by default in new shopping lists</span>
              </label>

              {/* Interactive Items Builder */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <label className="text-xs font-bold tracking-wider text-stone-500 uppercase">
                    Base Items ({baseFormItems.length})
                  </label>
                  <button
                    type="button"
                    disabled={baseFormItems.length >= 100}
                    onClick={() =>
                      setBaseFormItems((prev) => [
                        ...prev,
                        { name: '', amount: '1', unit: 'pcs', aisle: DEFAULT_AISLE },
                      ])
                    }
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-[#1f6f54] hover:bg-emerald-50 disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Item
                  </button>
                </div>

                <div className="space-y-2">
                  {baseFormItems.map((item, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-12 items-center gap-1.5 rounded-xl border border-stone-100 bg-stone-50/70 p-2"
                    >
                      <input
                        type="text"
                        value={item.name}
                        onChange={(e) =>
                          setBaseFormItems((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row))
                          )
                        }
                        placeholder="Item name (e.g. Greek yogurt)"
                        aria-label={`Item ${idx + 1} name`}
                        className="col-span-12 min-h-[40px] rounded-lg border border-stone-200 bg-white px-2.5 text-sm sm:col-span-5 sm:text-xs"
                      />
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={item.amount}
                        onChange={(e) =>
                          setBaseFormItems((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, amount: e.target.value } : row))
                          )
                        }
                        placeholder="Qty"
                        aria-label={`Item ${idx + 1} amount`}
                        className="col-span-3 min-h-[40px] rounded-lg border border-stone-200 bg-white px-2 text-sm sm:col-span-2 sm:text-xs"
                      />
                      <input
                        type="text"
                        value={item.unit}
                        onChange={(e) =>
                          setBaseFormItems((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, unit: e.target.value } : row))
                          )
                        }
                        placeholder="pcs / g / pack"
                        aria-label={`Item ${idx + 1} unit`}
                        className="col-span-3 min-h-[40px] rounded-lg border border-stone-200 bg-white px-2 text-sm sm:col-span-2 sm:text-xs"
                      />
                      <select
                        value={item.aisle}
                        onChange={(e) =>
                          setBaseFormItems((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, aisle: e.target.value } : row))
                          )
                        }
                        aria-label={`Item ${idx + 1} aisle`}
                        className="col-span-4 min-h-[40px] rounded-lg border border-stone-200 bg-white px-1.5 text-xs sm:col-span-2"
                      >
                        {AISLES.map((a) => (
                          <option key={a} value={a}>
                            {a}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          setBaseFormItems((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label={`Remove item ${idx + 1}`}
                        title="Remove item"
                        className="col-span-2 flex min-h-[40px] items-center justify-center rounded-lg text-stone-400 hover:bg-red-50 hover:text-red-600 sm:col-span-1"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={baseFormItems.length >= 100}
                  onClick={() =>
                    setBaseFormItems((prev) => [
                      ...prev,
                      { name: '', amount: '1', unit: 'pcs', aisle: DEFAULT_AISLE },
                    ])
                  }
                  className="mt-2 flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-stone-300 bg-white text-xs font-semibold text-[#1f6f54] transition hover:border-[#1f6f54] hover:bg-emerald-50/50 disabled:opacity-40"
                >
                  <Plus className="h-4 w-4" />
                  Add Item
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-stone-200 bg-stone-50 px-6 py-4">
              <button
                type="button"
                onClick={closeBaseForm}
                className="min-h-[44px] rounded-xl border border-stone-200 bg-white px-4 text-sm font-medium text-stone-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingBase}
                className="min-h-[44px] rounded-xl bg-[#1f6f54] px-5 text-sm font-semibold text-white hover:bg-[#175741] disabled:opacity-50"
              >
                {savingBase ? 'Saving...' : editingBase ? 'Save Changes' : 'Create Base'}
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
        destructive={confirmState?.destructive}
        busy={confirmBusy}
        onConfirm={runConfirm}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
};
