/**
 * @typedef {import('../src/types').Settlement} Settlement
 * @typedef {import('../src/types').SettlementExpense} SettlementExpense
 * @typedef {import('../src/types').SettlementParticipant} SettlementParticipant
 * @typedef {import('../src/types').SettlementTransfer} SettlementTransfer
 */

/**
 * @param {SettlementParticipant[]} participants
 * @returns {SettlementTransfer[]}
 */
export function computeMinimalTransfers(participants) {
  const debtors = participants
    .filter((p) => p.balance < -0.004)
    .map((p) => ({ name: p.name, remaining: -p.balance }))
    .sort((a, b) => b.remaining - a.remaining);

  const creditors = participants
    .filter((p) => p.balance > 0.004)
    .map((p) => ({ name: p.name, remaining: p.balance }))
    .sort((a, b) => b.remaining - a.remaining);

  /** @type {SettlementTransfer[]} */
  const transfers = [];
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

/**
 * Splits every expense by shares and works out who pays whom.
 * @param {{
 *   tripName: string;
 *   date?: string;
 *   currency?: string;
 *   notes?: string;
 *   people: { name: string; shares: number }[];
 *   expenses: { item: string; total: number; paidBy: string }[];
 *   createdBy: string;
 * }} input
 * @returns {Settlement}
 */
export function buildSettlement({ tripName, date, currency, notes, people, expenses, createdBy }) {
  const totalShares = people.reduce((acc, p) => acc + Math.max(1, p.shares), 0);
  const cleanExpenses = expenses
    .filter((ex) => ex.item.trim() && ex.total > 0)
    .map((ex) => ({
      item: ex.item.trim(),
      total: ex.total,
      paidBy: ex.paidBy.trim() || people[0].name,
    }));
  const totalCost = Math.round(cleanExpenses.reduce((s, e) => s + e.total, 0) * 100) / 100;

  /** @type {SettlementParticipant[]} */
  const participants = people.map((p, idx) => {
    const paid = cleanExpenses
      .filter((ex) => ex.paidBy.toLowerCase() === p.name.trim().toLowerCase())
      .reduce((s, ex) => s + ex.total, 0);
    const owes = (totalCost * Math.max(1, p.shares)) / totalShares;
    return {
      id: `p-${idx + 1}`,
      name: p.name.trim(),
      shares: Math.max(1, p.shares),
      paid: Math.round(paid * 100) / 100,
      owes: Math.round(owes * 1000) / 1000,
      balance: Math.round((paid - owes) * 1000) / 1000,
    };
  });

  /** @type {SettlementExpense[]} */
  const expenseDocs = cleanExpenses.map((ex) => ({
    ...ex,
    shares: Object.fromEntries(
      participants.map((p) => [p.name, Math.round(((ex.total * p.shares) / totalShares) * 1000) / 1000])
    ),
  }));

  const slug = tripName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  return {
    id: `${slug}-${Date.now().toString(36).slice(-4)}`,
    tripName: tripName.trim(),
    date:
      date?.trim() ||
      new Date().toLocaleDateString('en-GB', { month: '2-digit', year: 'numeric' }),
    currency: currency || 'EUR',
    totalCost,
    notes: (notes || '').trim(),
    participants,
    transfers: computeMinimalTransfers(participants),
    expenses: expenseDocs,
    createdBy,
    updatedAt: new Date().toISOString(),
  };
}
