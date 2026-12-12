import { useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../api';
import type { CoinTransaction, WorkspaceDetail } from '../types';

interface WalletPanelProps {
  workspace: WorkspaceDetail;
  refreshKey?: number;
}

export function WalletPanel({ workspace, refreshKey = 0 }: WalletPanelProps) {
  const [wallet, setWallet] = useState<{ coinBalance: number; totalEarned: number; totalSpent: number } | null>(null);
  const [transactions, setTransactions] = useState<CoinTransaction[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [txs, w] = await Promise.all([
          apiRequest<CoinTransaction[]>(`/workspaces/${workspace.id}/transactions`),
          workspace.myMembership
            ? apiRequest<{ coinBalance: number; totalEarned: number; totalSpent: number }>(
                `/workspaces/${workspace.id}/wallet`,
              )
            : Promise.resolve(null),
        ]);
        if (!active) return;
        setTransactions(txs);
        setWallet(w);
      } catch (err) {
        if (active) setError(err instanceof ApiError ? err.message : 'Error cargando billetera');
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [workspace.id, workspace.myMembership, refreshKey]);

  return (
    <section>
      {error ? <div className="alert error">{error}</div> : null}

      {wallet ? (
        <div className="grid" style={{ marginBottom: '1rem' }}>
          <div className="card">
            <span className="muted">Saldo disponible</span>
            <h2 style={{ fontSize: '2rem', color: 'var(--gold-strong)', marginTop: '0.25rem' }}>
              🪙 {wallet.coinBalance} GoldyCoins
            </h2>
          </div>
          <div className="card">
            <span className="muted">Total ganado</span>
            <h2 style={{ fontSize: '1.6rem', color: 'var(--green)', marginTop: '0.25rem' }}>
              +{wallet.totalEarned}
            </h2>
          </div>
          <div className="card">
            <span className="muted">Total canjeado</span>
            <h2 style={{ fontSize: '1.6rem', color: 'var(--text)', marginTop: '0.25rem' }}>
              -{wallet.totalSpent}
            </h2>
          </div>
        </div>
      ) : null}

      <div className="card">
        <h2 style={{ marginBottom: '0.75rem' }}>Historial de movimientos (Ledger)</h2>
        {transactions.length === 0 ? (
          <p className="muted">Todavía no hay movimientos de GoldyCoin en este espacio.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Miembro</th>
                  <th>Tipo</th>
                  <th>Descripción</th>
                  <th>Monto</th>
                  <th>Saldo</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((t) => (
                  <tr key={t.id}>
                    <td>{t.createdAt}</td>
                    <td>{t.memberName}</td>
                    <td>
                      <span className="badge">{t.type}</span>
                    </td>
                    <td>{t.description}</td>
                    <td style={{ fontWeight: 700, color: t.amount > 0 ? 'var(--green)' : 'var(--red)' }}>
                      {t.amount > 0 ? `+${t.amount}` : t.amount}
                    </td>
                    <td>🪙 {t.balanceAfter}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
