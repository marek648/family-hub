export interface FamilyMember {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  hasDriveAccess: boolean;
  driveRole: 'editor' | 'viewer';
  folderId: string;
  folderName: string;
  verifiedAt: string;
}

export interface Ingredient {
  name: string;
  amount: number;
  unit: string;
  aisle: string;
}

export interface Recipe {
  id: string;
  title: string;
  emoji: string;
  image?: string;
  driveImageId?: string;
  category: string;
  prepTime: string;
  servings: number;
  healthRating: number;
  healthNote?: string;
  description: string;
  ingredients: Ingredient[];
  steps: string[];
  createdBy: string;
  createdByName?: string;
  createdAt?: string;
  updatedAt: string;
}

export interface GroceryBase {
  id: string;
  name: string;
  emoji: string;
  description: string;
  enabledByDefault: boolean;
  items: Ingredient[];
  createdBy: string;
  updatedAt: string;
}

export interface ShoppingListAmount {
  amount: number;
  unit: string;
}

export interface ShoppingListItem {
  key: string;
  name: string;
  amount: number;
  unit: string;
  extraAmounts?: ShoppingListAmount[];
  aisle: string;
  checked: boolean;
  sources: string[];
}

export interface ShoppingList {
  id: string;
  title: string;
  sources: string[];
  items: ShoppingListItem[];
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
  webViewLink?: string;
  thumbnailLink?: string;
  iconLink?: string;
}

export interface SettlementParticipant {
  id: string;
  name: string;
  shares: number;
  paid: number;
  owes: number;
  balance: number;
}

export interface SettlementTransfer {
  id: string;
  from: string;
  to: string;
  amount: number;
  exactAmount?: number;
  paid: boolean;
}

export interface SettlementExpense {
  item: string;
  total: number;
  paidBy: string;
  shares?: Record<string, number>;
  tatinoShare?: number;
  marekShare?: number;
  matejShare?: number;
}

export interface Settlement {
  id: string;
  tripName: string;
  date: string;
  currency: string;
  totalCost: number;
  notes?: string;
  participants: SettlementParticipant[];
  transfers: SettlementTransfer[];
  expenses: SettlementExpense[];
  createdBy: string;
  updatedAt: string;
}
