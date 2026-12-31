import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Circle,
  Plus,
  RefreshCw,
  Trash2,
  Wallet,
  X,
  Receipt,
} from 'lucide-react';
import { doc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  FamilyMember,
  Settlement,
  SettlementExpense,
  SettlementParticipant,
  SettlementTransfer,
} from '../types';
import { ConfirmModal } from './ConfirmModal';

interface SettlementsSectionProps {
  member: FamilyMember;
  settlements: Settlement[];
  driveConnected: boolean;
  syncingDrive: boolean;
  onSyncFromDrive: () => Promise<void>;
  onReconnectDrive: () => void;
  onNotify: (msg: string) => void;
}

function formatMoney(amount: number, currency = 'EUR'): string {
  const symbol = currency === 'EUR' ? '€' : currency;
  return `${amount.toLocaleString('en-IE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${symbol}`;
}

function computeMinimalTransfers(participants: SettlementParticipant[]): SettlementTransfer[] {
  const debtors = participants
    .filter((p) => p.balance < -0.004)
    .map((p) => ({ name: p.name, remaining: -p.balance }))
    .sort((a, b) => b.remaining - a.remaining);

  const creditors = participants
    .filter((p) => p.balance > 0.004)
    .map((p) => ({ name: p.name, remaining: p.balance }))
    .sort((a, b) => b.remaining - a.remaining);

  const transfers: SettlementTransfer[] = [];
  let i = 0;
  let j = 0;
  let idx = 1;

  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].remaining, creditors[j].remaining);
    if (pay > 0.004) {
      transfers.push({
        id: `t${idx++}`,
        from: debtors[i].name,
        to: creditors[j].name,
        amount: Math.round(pay * 100) / 100,
        exactAmount: Math.round(pay * 1000) / 1000,
        paid: false,
      });
    }
    debtors[i].remaining -= pay;
    creditors[j].remaining -= pay;
    if (debtors[i].remaining <= 0.004) i++;
    if (creditors[j].remaining <= 0.004) j++;
  }
  return transfers;
}

export const SettlementsSection: React.FC<SettlementsSectionProps> = ({
  member,
  settlements,
  driveConnected,
  syncingDrive,
  onSyncFromDrive,
  onReconnectDrive,
  onNotify,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showNewModal, setShowNewModal] = useState(false);

  // New settlement builder state
  const [tripName, setTripName] = useState('');
  const [tripDate, setTripDate] = useState('');
  const [notes, setNotes] = useState('');
  const [people, setPeople] = useState<{ name: string; shares: number }[]>([
    { name: 'Tatino (2 os.)', shares: 2 },
    { name: 'Marek', shares: 1 },
    { name: 'Matej', shares: 1 },
  ]);
  const [draftExpenses, setDraftExpenses] = useState<
    { item: string; total: string; paidBy: string }[]
  >([{ item: '', total: '', paidBy: 'Marek' }]);

  const [confirmDelete, setConfirmDelete] = useState<Settlement | null>(null);
  const [busyDelete, setBusyDelete] = useState(false);

  const activeSettlement = useMemo(() => {
    if (selectedId) {
      const found = settlements.find((s) => s.id === selectedId);
      if (found) return found;
    }
    return settlements[0] || null;
  }, [settlements, selectedId]);

  const handleToggleTransferPaid = async (settlement: Settlement, transferId: string) => {
    const updatedTransfers = settlement.transfers.map((t) =>
      t.id === transferId ? { ...t, paid: !t.paid } : t
    );
    try {
      await updateDoc(doc(db, 'settlements', settlement.id), {
        transfers: updatedTransfers,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `settlements/${settlement.id}`);
    }
  };

  const handleCreateSettlement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tripName.trim()) return;

    const cleanPeople = people.filter((p) => p.name.trim());
    const totalShares = cleanPeople.reduce((acc, p) => acc + Math.max(1, p.shares), 0);
    if (cleanPeople.length < 2 || totalShares === 0) {
      onNotify('Add at least two participants.');
      return;
    }

    const cleanExpenses = draftExpenses
      .filter((ex) => ex.item.trim() && Number(ex.total) > 0)
      .map((ex) => ({
        item: ex.item.trim(),
        total: Number(ex.total),
        paidBy: ex.paidBy.trim() || cleanPeople[0].name,
      }));

    const totalCost = Math.round(cleanExpenses.reduce((s, e) => s + e.total, 0) * 100) / 100;

    const participants: SettlementParticipant[] = cleanPeople.map((p, idx) => {
      const paid = cleanExpenses
        .filter((ex) => ex.paidBy.toLowerCase() === p.name.trim().toLowerCase())
        .reduce((s, ex) => s + ex.total, 0);
      const owes = (totalCost * Math.max(1, p.shares)) / totalShares;
      const balance = Math.round((paid - owes) * 1000) / 1000;
      return {
        id: `p-${idx + 1}`,
        name: p.name.trim(),
        shares: Math.max(1, p.shares),
        paid: Math.round(paid * 100) / 100,
        owes: Math.round(owes * 1000) / 1000,
        balance,
      };
    });

    const expenses: SettlementExpense[] = cleanExpenses.map((ex) => {
      const shareMap: Record<string, number> = {};
      for (const p of participants) {
        shareMap[p.name] = Math.round(((ex.total * p.shares) / totalShares) * 1000) / 1000;
      }
      return {
        item: ex.item,
        total: ex.total,
        paidBy: ex.paidBy,
        shares: shareMap,
      };
    });

    const transfers = computeMinimalTransfers(participants);
    const id = `${tripName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')}-${Date.now().toString(36).slice(-4)}`;

    const docData: Settlement = {
      id,
      tripName: tripName.trim(),
      date: tripDate.trim() || new Date().toLocaleDateString('en-GB', { month: '2-digit', year: 'numeric' }),
      currency: 'EUR',
      totalCost,
      notes: notes.trim(),
      participants,
      transfers,
      expenses,
      createdBy: member.uid,
      updatedAt: new Date().toISOString(),
    };

    try {
      await setDoc(doc(db, 'settlements', id), docData);
      setSelectedId(id);
      setShowNewModal(false);
      setTripName('');
      setTripDate('');
      setNotes('');
      setDraftExpenses([{ item: '', total: '', paidBy: cleanPeople[0].name }]);
      onNotify(`Saved settlement for "${docData.tripName}"!`);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `settlements/${id}`);
    }
  };

  const handleDeleteSettlement = async () => {
    if (!confirmDelete) return;
    setBusyDelete(true);
    try {
      await deleteDoc(doc(db, 'settlements', confirmDelete.id));
      if (selectedId === confirmDelete.id) setSelectedId(null);
      onNotify(`Deleted settlement "${confirmDelete.tripName}".`);
      setConfirmDelete(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `settlements/${confirmDelete.id}`);
    } finally {
      setBusyDelete(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-700">
            <Wallet className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-stone-900">Settlements &amp; Balances</h2>
            <p className="text-xs text-stone-500">
              Trip cost splits, who owes whom, and live payment status
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {driveConnected ? (
            <button
              type="button"
              onClick={() => onSyncFromDrive()}
              disabled={syncingDrive}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${syncingDrive ? 'animate-spin' : ''}`} />
              Sync from Drive
            </button>
          ) : (
            <button
              type="button"
              onClick={onReconnectDrive}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 text-sm font-medium text-indigo-800 hover:bg-indigo-100"
            >
              <RefreshCw className="h-4 w-4" />
              Reconnect Drive
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="flex min-h-[44px] items-center gap-2 rounded-xl bg-indigo-700 px-4 text-sm font-semibold text-white shadow-xs transition hover:bg-indigo-800"
          >
            <Plus className="h-4 w-4" />
            New Settlement
          </button>
        </div>
      </div>

      {/* Trip Selector Pills */}
      {settlements.length > 0 && (
        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
          {settlements.map((s) => {
            const active = activeSettlement?.id === s.id;
            const allPaid = s.transfers.length > 0 && s.transfers.every((t) => t.paid);
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelectedId(s.id)}
                className={`flex min-h-[42px] shrink-0 items-center gap-2 rounded-xl border px-4 text-sm font-semibold transition ${
                  active
                    ? 'border-indigo-700 bg-indigo-700 text-white shadow-xs'
                    : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                }`}
              >
                <span>
                  {s.tripName} ({s.date})
                </span>
                {allPaid && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                      active ? 'bg-white/20 text-white' : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    Settled
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {!activeSettlement ? (
        <div className="rounded-3xl border border-dashed border-stone-300 bg-white p-12 text-center">
          <Receipt className="mx-auto h-10 w-10 text-stone-300" />
          <p className="mt-3 text-base font-semibold text-stone-800">No settlements loaded yet</p>
          <p className="mt-1 text-sm text-stone-500">
            Tap &ldquo;Sync from Drive&rdquo; to import SkiWelt 12/2026 from your private Drive
            folder, or create a new trip settlement.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Summary Banner */}
          <div className="rounded-3xl bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 p-6 text-white shadow-lg">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold tracking-wider text-indigo-300 uppercase">
                  Trip Settlement · {activeSettlement.date}
                </p>
                <h3 className="mt-1 text-2xl font-bold">{activeSettlement.tripName}</h3>
                <p className="mt-2 text-sm text-slate-300">
                  Total Trip Cost:{' '}
                  <strong className="text-lg text-white">
                    {formatMoney(activeSettlement.totalCost, activeSettlement.currency)}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirmDelete(activeSettlement)}
                className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white/10 px-3.5 text-xs font-semibold text-white/90 hover:bg-red-500/80"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            </div>

            {/* Required Transfers */}
            <div className="mt-5">
              <p className="mb-2.5 text-xs font-bold tracking-wider text-indigo-200 uppercase">
                Transfers Needed ({activeSettlement.transfers.filter((t) => t.paid).length}/
                {activeSettlement.transfers.length} Paid)
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {activeSettlement.transfers.map((t) => (
                  <div
                    key={t.id}
                    className={`flex items-center justify-between gap-3 rounded-2xl border p-4 transition ${
                      t.paid
                        ? 'border-emerald-400/40 bg-emerald-500/15'
                        : 'border-white/15 bg-white/10'
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-2 text-sm font-semibold">
                        <span>{t.from}</span>
                        <ArrowRight className="h-4 w-4 text-indigo-300" />
                        <span>{t.to}</span>
                      </div>
                      <p className="mt-1 text-xl font-bold">
                        {formatMoney(t.amount, activeSettlement.currency)}
                      </p>
                      {t.exactAmount && Math.abs(t.exactAmount - t.amount) > 0.0001 && (
                        <p className="text-[11px] text-slate-300">
                          Exact: {t.exactAmount.toFixed(3)} €
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleTransferPaid(activeSettlement, t.id)}
                      className={`flex min-h-[44px] items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition ${
                        t.paid
                          ? 'bg-emerald-500 text-white hover:bg-emerald-600'
                          : 'bg-white text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      {t.paid ? (
                        <>
                          <CheckCircle2 className="h-4 w-4" />
                          Paid
                        </>
                      ) : (
                        <>
                          <Circle className="h-4 w-4" />
                          Mark Paid
                        </>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Participant Balances */}
          <div className="grid gap-3 sm:grid-cols-3">
            {activeSettlement.participants.map((p) => {
              const isCreditor = p.balance > 0.004;
              const isDebtor = p.balance < -0.004;
              return (
                <div
                  key={p.id}
                  className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="font-bold text-stone-900">{p.name}</h4>
                    <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-600">
                      {p.shares} share{p.shares === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="mt-3 space-y-1 text-xs text-stone-600">
                    <div className="flex justify-between">
                      <span>Paid upfront</span>
                      <span className="font-semibold text-stone-900">
                        {formatMoney(p.paid, activeSettlement.currency)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>Fair share</span>
                      <span className="font-semibold text-stone-900">
                        {p.owes.toFixed(p.owes % 0.01 !== 0 ? 3 : 2)} €
                      </span>
                    </div>
                  </div>
                  <div
                    className={`mt-3 rounded-xl px-3 py-2 text-sm font-bold ${
                      isCreditor
                        ? 'bg-emerald-50 text-emerald-800'
                        : isDebtor
                          ? 'bg-rose-50 text-rose-800'
                          : 'bg-stone-100 text-stone-700'
                    }`}
                  >
                    {isCreditor
                      ? `+${p.balance.toFixed(p.balance % 0.01 !== 0 ? 3 : 2)} € (to receive)`
                      : isDebtor
                        ? `${p.balance.toFixed(2)} € (to pay)`
                        : '0.00 € (even)'}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Itemized Expenses Table */}
          <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xs">
            <div className="border-b border-stone-100 px-5 py-4">
              <h4 className="text-sm font-bold text-stone-900">Expense Breakdown</h4>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="bg-stone-50 text-xs font-semibold text-stone-500 uppercase">
                  <tr>
                    <th className="px-5 py-3">Item</th>
                    <th className="px-4 py-3 text-right">Total</th>
                    {activeSettlement.participants.map((p) => (
                      <th key={p.id} className="px-4 py-3 text-right">
                        {p.name}
                      </th>
                    ))}
                    <th className="px-5 py-3">Paid by</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {activeSettlement.expenses.map((ex, idx) => (
                    <tr key={`${ex.item}-${idx}`} className="hover:bg-stone-50/70">
                      <td className="px-5 py-3 font-medium text-stone-900">{ex.item}</td>
                      <td className="px-4 py-3 text-right font-semibold text-stone-900">
                        {formatMoney(ex.total, activeSettlement.currency)}
                      </td>
                      {activeSettlement.participants.map((p, pIdx) => {
                        let val: number | undefined = ex.shares?.[p.name];
                        if (val === undefined) {
                          if (pIdx === 0 && typeof ex.tatinoShare === 'number') val = ex.tatinoShare;
                          else if (pIdx === 1 && typeof ex.marekShare === 'number') val = ex.marekShare;
                          else if (pIdx === 2 && typeof ex.matejShare === 'number') val = ex.matejShare;
                        }
                        return (
                          <td key={p.id} className="px-4 py-3 text-right text-stone-600">
                            {typeof val === 'number'
                              ? `${val.toFixed(val % 0.01 !== 0 ? 3 : 2)} €`
                              : '—'}
                          </td>
                        );
                      })}
                      <td className="px-5 py-3 text-xs text-stone-600">{ex.paidBy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {activeSettlement.notes && (
              <div className="border-t border-stone-100 bg-stone-50/80 px-5 py-3.5 text-xs leading-relaxed text-stone-600">
                <strong className="text-stone-800">Notes:</strong> {activeSettlement.notes}
              </div>
            )}
          </div>
        </div>
      )}

      {/* NEW SETTLEMENT MODAL */}
      {showNewModal && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleCreateSettlement}
            className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl"
          >
            <div className="flex items-center justify-between border-b border-stone-200 px-6 py-4">
              <h3 className="text-lg font-bold text-stone-900">New Trip Settlement</h3>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-6">
              <div className="grid gap-3 sm:grid-cols-3">
                <input
                  type="text"
                  required
                  value={tripName}
                  onChange={(e) => setTripName(e.target.value)}
                  placeholder="Trip name (e.g. Ischgl) *"
                  className="min-h-[44px] rounded-xl border border-stone-200 px-3.5 text-sm sm:col-span-2"
                />
                <input
                  type="text"
                  value={tripDate}
                  onChange={(e) => setTripDate(e.target.value)}
                  placeholder="Date (e.g. 11/2026)"
                  className="min-h-[44px] rounded-xl border border-stone-200 px-3.5 text-sm"
                />
              </div>

              {/* Participants */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <label className="text-xs font-bold tracking-wider text-stone-500 uppercase">
                    Participants &amp; Shares
                  </label>
                  <button
                    type="button"
                    onClick={() => setPeople((prev) => [...prev, { name: '', shares: 1 }])}
                    className="text-xs font-semibold text-indigo-700 hover:underline"
                  >
                    + Add person
                  </button>
                </div>
                <div className="space-y-2">
                  {people.map((p, idx) => (
                    <div key={idx} className="flex gap-2">
                      <input
                        type="text"
                        value={p.name}
                        onChange={(e) =>
                          setPeople((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row))
                          )
                        }
                        placeholder="Name"
                        className="min-h-[40px] flex-1 rounded-lg border border-stone-200 px-3 text-sm"
                      />
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={p.shares}
                        onChange={(e) =>
                          setPeople((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, shares: Number(e.target.value) } : row
                            )
                          )
                        }
                        aria-label="Shares"
                        className="min-h-[40px] w-20 rounded-lg border border-stone-200 px-2.5 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setPeople((prev) => prev.filter((_, i) => i !== idx))}
                        className="flex h-10 w-10 items-center justify-center rounded-lg text-stone-400 hover:bg-red-50 hover:text-red-600"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Expenses */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <label className="text-xs font-bold tracking-wider text-stone-500 uppercase">
                    Expenses (split by shares)
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftExpenses((prev) => [
                        ...prev,
                        { item: '', total: '', paidBy: people[0]?.name || '' },
                      ])
                    }
                    className="text-xs font-semibold text-indigo-700 hover:underline"
                  >
                    + Add expense
                  </button>
                </div>
                <div className="space-y-2">
                  {draftExpenses.map((ex, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2">
                      <input
                        type="text"
                        value={ex.item}
                        onChange={(e) =>
                          setDraftExpenses((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, item: e.target.value } : r))
                          )
                        }
                        placeholder="Expense (e.g. Fuel)"
                        className="col-span-5 min-h-[40px] rounded-lg border border-stone-200 px-2.5 text-xs"
                      />
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={ex.total}
                        onChange={(e) =>
                          setDraftExpenses((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, total: e.target.value } : r))
                          )
                        }
                        placeholder="€ Amount"
                        className="col-span-3 min-h-[40px] rounded-lg border border-stone-200 px-2.5 text-xs"
                      />
                      <select
                        value={ex.paidBy}
                        onChange={(e) =>
                          setDraftExpenses((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, paidBy: e.target.value } : r))
                          )
                        }
                        className="col-span-3 min-h-[40px] rounded-lg border border-stone-200 bg-stone-50 px-2 text-xs"
                      >
                        {people
                          .filter((p) => p.name.trim())
                          .map((p) => (
                            <option key={p.name} value={p.name}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => setDraftExpenses((prev) => prev.filter((_, i) => i !== idx))}
                        className="col-span-1 flex items-center justify-center rounded-lg text-stone-400 hover:bg-red-50 hover:text-red-600"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional notes or split assumptions..."
                className="w-full rounded-xl border border-stone-200 p-3 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-stone-200 bg-stone-50 px-6 py-4">
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="min-h-[44px] rounded-xl border border-stone-200 bg-white px-4 text-sm font-medium text-stone-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] rounded-xl bg-indigo-700 px-5 text-sm font-semibold text-white hover:bg-indigo-800"
              >
                Calculate &amp; Save
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title="Delete Trip Settlement"
        actionDescription="Permanently remove this trip settlement and its payment records."
        targetLabel={confirmDelete ? `${confirmDelete.tripName} (${confirmDelete.date})` : ''}
        itemCount={confirmDelete?.expenses.length}
        confirmLabel="Delete Settlement"
        destructive
        busy={busyDelete}
        onConfirm={handleDeleteSettlement}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
};
