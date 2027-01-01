import * as z from 'zod';
import { buildSettlement } from '../../../shared/settlements.js';
import { ToolError } from '../hubStore.js';
import { fold, idSchema } from './common.js';

const name = z.string().trim().min(1).max(60);

export function registerSettlementTools({ tool, store, member, link }) {
  const url = link({ tab: 'settlements' });

  tool(
    'read',
    'list_settlements',
    {
      title: 'List trip settlements',
      description: 'All trip cost settlements with their totals and the transfers that are still unpaid.',
    },
    async () => ({
      url,
      settlements: (await store.all('settlements'))
        .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
        .map((s) => ({
          id: s.id,
          tripName: s.tripName,
          date: s.date,
          totalCost: s.totalCost,
          currency: s.currency,
          settled: s.transfers.every((t) => t.paid),
          unpaid: s.transfers
            .filter((t) => !t.paid)
            .map(({ id, from, to, amount }) => ({ id, from, to, amount })),
        })),
    })
  );

  tool(
    'read',
    'get_settlement',
    {
      title: 'Read a trip settlement',
      description: 'Expenses, what each person paid and owes, and who has to pay whom.',
      input: z.object({ settlement_id: idSchema('Settlement') }),
    },
    async ({ settlement_id }) => ({ ...(await store.get('settlements', settlement_id)), url })
  );

  tool(
    'create',
    'create_settlement',
    {
      title: 'Create a trip settlement',
      description:
        'Splits trip expenses by shares and works out the fewest transfers. Every expense is split between all participants. A settlement cannot be edited later, so confirm the numbers first.',
      input: z.object({
        trip_name: z.string().trim().min(1).max(100),
        date: z.string().trim().max(40).optional().describe('MM/YYYY; default is the current month'),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .default('EUR'),
        notes: z.string().trim().max(1000).optional(),
        participants: z
          .array(
            z.object({
              name,
              shares: z.int().min(1).max(50).default(1).describe('Number of people this entry pays for'),
            })
          )
          .min(2)
          .max(30),
        expenses: z
          .array(
            z.object({
              item: z.string().trim().min(1).max(200),
              total: z.number().positive().max(1_000_000),
              paid_by: name.describe('Name of one of the participants'),
            })
          )
          .min(1)
          .max(150),
      }),
    },
    async ({ trip_name, date, currency, notes, participants, expenses }) => {
      const byName = new Map(participants.map((p) => [fold(p.name), p.name]));
      if (byName.size !== participants.length) throw new ToolError('Participant names must be unique.');
      const settlement = await store.create(
        'settlements',
        buildSettlement({
          tripName: trip_name,
          date,
          currency,
          notes,
          people: participants,
          expenses: expenses.map(({ item, total, paid_by }) => {
            const paidBy = byName.get(fold(paid_by));
            if (!paidBy) {
              throw new ToolError(
                `"${paid_by}" paid for "${item}" but is not a participant (${participants.map((p) => p.name).join(', ')}).`
              );
            }
            return { item, total, paidBy };
          }),
          createdBy: member.uid,
        })
      );
      return { created: settlement, url };
    }
  );

  tool(
    'update',
    'set_transfer_paid',
    {
      title: 'Mark a transfer as paid',
      description: 'Marks one transfer of a settlement as paid, or unpaid again.',
      input: z.object({
        settlement_id: idSchema('Settlement'),
        transfer_id: z.string().min(1).max(60).describe('Transfer ID such as "t1"'),
        paid: z.boolean().default(true),
      }),
    },
    async ({ settlement_id, transfer_id, paid }) => {
      const updated = await store.update('settlements', settlement_id, ({ transfers }) => {
        if (!transfers.some((t) => t.id === transfer_id)) {
          throw new ToolError(`No transfer "${transfer_id}". Transfers: ${transfers.map((t) => t.id).join(', ') || 'none'}.`);
        }
        return { transfers: transfers.map((t) => (t.id === transfer_id ? { ...t, paid } : t)) };
      });
      return { tripName: updated.tripName, transfers: updated.transfers, url };
    }
  );

  tool(
    'destroy',
    'delete_settlement',
    {
      title: 'Delete a trip settlement',
      description: 'Permanently removes a settlement for the whole family.',
      input: z.object({ settlement_id: idSchema('Settlement') }),
    },
    async ({ settlement_id }) => ({ deleted: (await store.remove('settlements', settlement_id)).tripName })
  );
}
