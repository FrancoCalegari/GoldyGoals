import type { Db } from '../db/index.ts';
import { newId } from './crypto.ts';
import { AppError } from './errors.ts';

export type CoinTransactionType =
  | 'GOAL_REWARD'
  | 'REDEMPTION_SPEND'
  | 'REDEMPTION_REFUND'
  | 'MANUAL_ADJUSTMENT';

export interface ApplyCoinDeltaInput {
  workspaceId: string;
  memberId: string;
  amount: number;
  type: CoinTransactionType;
  description: string;
  referenceType?: string | null;
  referenceId?: string | null;
  createdByMemberId?: string | null;
}

export function applyCoinDelta(db: Db, input: ApplyCoinDeltaInput): { transactionId: string; balanceAfter: number } {
  if (!Number.isInteger(input.amount) || input.amount === 0) {
    throw new AppError(400, 'INVALID_COIN_AMOUNT', 'Coin amount must be a non-zero integer');
  }

  const updateRes = db
    .prepare(
      `UPDATE workspace_members
       SET coin_balance = coin_balance + ?
       WHERE id = ? AND workspace_id = ? AND status = 'ACTIVE' AND coin_balance + ? >= 0`,
    )
    .run(input.amount, input.memberId, input.workspaceId, input.amount);

  if (updateRes.changes !== 1) {
    const member = db
      .prepare('SELECT id, status, coin_balance FROM workspace_members WHERE id = ? AND workspace_id = ?')
      .get(input.memberId, input.workspaceId) as { id: string; status: string; coin_balance: number } | undefined;

    if (!member) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found');
    }
    if (member.status !== 'ACTIVE') {
      throw new AppError(403, 'MEMBER_INACTIVE', 'Member is not active in this workspace');
    }
    throw new AppError(409, 'INSUFFICIENT_COINS', 'Insufficient GoldyCoin balance');
  }

  const updated = db
    .prepare('SELECT coin_balance FROM workspace_members WHERE id = ?')
    .get(input.memberId) as { coin_balance: number };

  const transactionId = newId();
  db.prepare(
    `INSERT INTO coin_transactions (
      id, workspace_id, member_id, amount, balance_after, type,
      reference_type, reference_id, description, created_by_member_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    transactionId,
    input.workspaceId,
    input.memberId,
    input.amount,
    updated.coin_balance,
    input.type,
    input.referenceType ?? null,
    input.referenceId ?? null,
    input.description,
    input.createdByMemberId ?? null,
  );

  return { transactionId, balanceAfter: updated.coin_balance };
}
