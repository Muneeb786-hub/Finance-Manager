import { beforeEach, describe, expect, it, vi } from 'vitest';
import { zodResolver } from '@hookform/resolvers/zod';

const db = vi.hoisted(() => ({
  transaction: { deleteMany: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  category: { findMany: vi.fn() },
  account: { findMany: vi.fn() },
}));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => ({ user: { id: 'user-1' } })) }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/db', () => ({ db }));

import { DELETE as bulkDelete } from '@/app/api/transactions/bulk/route';
import { POST as importCsv } from '@/app/api/transactions/import/route';
import { GET as listTransactions } from '@/app/api/transactions/route';
import { AccountDataWipeSchema, LoginSchema, SavingsGoalSchema, TransactionSchema } from '@/lib/validations';

const transaction = {
  type: 'EXPENSE' as const,
  amount: '12.50',
  categoryId: 'category-1',
  date: '2026-12-31',
  description: 'Lunch',
};
const jsonRequest = (method: string, body: unknown) =>
  new Request('http://localhost/api/transactions', { method, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  db.transaction.deleteMany.mockResolvedValue({ count: 2 });
  db.transaction.findMany.mockResolvedValue([]);
  db.category.findMany.mockResolvedValue([]);
  db.account.findMany.mockResolvedValue([]);
});

describe('oversized lists', () => {
  it('reports one problem for a huge tag list instead of one per tag', () => {
    const result = TransactionSchema.safeParse({ ...transaction, tags: Array(200_000).fill(1) });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]).toMatchObject({ path: ['tags'], message: 'Use at most 1,000 tags' });
  });

  it('still accepts tags up to the limit', () => {
    expect(TransactionSchema.safeParse({ ...transaction, tags: Array(1_000).fill('food') }).success).toBe(true);
  });

  it('rejects a huge bulk delete without touching the database', async () => {
    const response = await bulkDelete(jsonRequest('DELETE', { ids: Array(200_000).fill(1) }));
    expect(response.status).toBe(400);
    expect((await response.json()).errors).toEqual({ ids: ['Delete at most 10,000 transactions at a time'] });
    expect(db.transaction.deleteMany).not.toHaveBeenCalled();
  });

  it('still deletes a normal selection and rejects an empty one', async () => {
    expect((await bulkDelete(jsonRequest('DELETE', { ids: ['a', 'b'] }))).status).toBe(200);
    expect(db.transaction.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['a', 'b'] }, userId: 'user-1' } });
    const empty = await bulkDelete(jsonRequest('DELETE', { ids: [] }));
    expect((await empty.json()).errors).toEqual({ ids: ['At least one ID must be provided'] });
  });
});

describe('validation behavior', () => {
  it('fills in the same defaults and converts amounts to numbers', () => {
    expect(TransactionSchema.parse(transaction)).toEqual({
      ...transaction, amount: 12.5, paymentMethod: 'OTHER', tags: [], isRecurring: false,
    });
    expect(SavingsGoalSchema.parse({ title: 'Trip', targetAmount: '500' })).toEqual({
      title: 'Trip', targetAmount: 500, category: 'General', currentAmount: 0, icon: 'target', color: '#3b82f6',
    });
  });

  it.each(['me@example.com', 'Me.X+1@Example.co.uk', "o'neil@example.com"])('accepts the email %s', (email) => {
    expect(LoginSchema.safeParse({ email, password: 'secret' }).success).toBe(true);
  });

  it.each(['a..b@example.com', '.a@example.com', 'a@b'])('rejects the email %s', (email) => {
    expect(LoginSchema.safeParse({ email, password: 'secret' }).success).toBe(false);
  });

  it('keeps the wipe confirmation message', () => {
    const result = AccountDataWipeSchema.safeParse({ confirmationPhrase: 'delete' });
    expect(result.error?.issues[0].message).toBe('Please type "DELETE MY DATA" exactly to confirm');
  });

  it('gives forms field errors and converted values', async () => {
    const resolve = zodResolver(TransactionSchema);
    const options = { fields: {}, shouldUseNativeValidation: false };
    const invalid = await resolve({ ...transaction, amount: '0', description: '' }, undefined, options);
    expect(invalid.errors).toMatchObject({
      amount: { message: 'Amount must be greater than 0' },
      description: { message: 'Description is required' },
    });
    const valid = await resolve(transaction, undefined, options);
    expect(valid.errors).toEqual({});
    expect(valid.values).toMatchObject({ amount: 12.5 });
  });

  it('keeps the messages shown in the CSV import preview', async () => {
    const preview = async (csv: string) => {
      const response = await importCsv(jsonRequest('POST', { csv }));
      return (await response.json()).preview.map((row: { errors: string[] }) => row.errors);
    };
    expect(await preview([
      'date,type,amount,category,description',
      '2026-12-31,transfer,12,Food,Lunch',
      '2026-12-31,expense,abc,Food,Lunch',
      '2026-12-31,expense,1e999,Food,Lunch',
      '2026-12-31,expense,-1,Food,',
      'someday,expense,12,Food,Lunch',
    ].join('\n'))).toEqual([
      ["Invalid enum value. Expected 'INCOME' | 'EXPENSE', received 'TRANSFER'"],
      ['Expected number, received nan'],
      ['Number must be finite'],
      ['Number must be greater than 0', 'String must contain at least 1 character(s)'],
      ['Invalid date'],
    ]);
    expect(await preview('amount,category,description\n12,Food,Lunch')).toEqual([['Required', 'Required']]);
  });

  it('rejects a page number too large for the database', async () => {
    const response = await listTransactions(new Request('http://localhost/api/transactions?page=100000000000000000000'));
    expect(response.status).toBe(400);
  });
});
