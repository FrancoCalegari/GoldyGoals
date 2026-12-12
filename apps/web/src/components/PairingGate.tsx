import { useState, type FormEvent } from 'react';
import { ApiError, apiRequest } from '../api';
import type { WorkspaceSummary } from '../types';

interface PairingGateProps {
  workspace: WorkspaceSummary;
  onRefresh: () => Promise<void>;
}

export function PairingGate({ workspace, onRefresh }: PairingGateProps) {
  const [joinCode, setJoinCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const isPendingApproval = workspace.membership.status === 'PENDING_APPROVAL';

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(workspace.inviteCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  async function handleJoinOther(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setLoading(true);
    try {
      await apiRequest('/workspaces/join', {
        method: 'POST',
        body: { inviteCode: joinCode.trim().toUpperCase() },
      });
      setJoinCode('');
      setMessage('Te vinculaste correctamente.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo usar ese código');
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="card" style={{ maxWidth: '640px', margin: '1rem auto' }}>
      {isPendingApproval ? (
        <>
          <span className="badge pending">Pendiente de aprobación</span>
          <h2 style={{ marginTop: '0.5rem' }}>Solicitud enviada a {workspace.name}</h2>
          <p className="muted">
            Tu cuenta de estudiante está vinculada a la institución, pero un administrador de la institución o de la
            plataforma debe aprobar tu ingreso antes de acceder a cursos, metas y premios.
          </p>
          <button type="button" className="primary" onClick={() => void onRefresh()}>
            Comprobar estado
          </button>
        </>
      ) : (
        <>
          <span className="badge pending">Se requieren 2 cuentas</span>
          <h2 style={{ marginTop: '0.5rem' }}>Falta vincular a tu pareja en {workspace.name}</h2>
          <p className="muted">
            El modo por defecto de GoldyGoals funciona en pareja: se necesitan 2 cuentas vinculadas para crear metas,
            cuestionarios y premios mutuamente. Comparte este código con tu pareja para que se registre o se una:
          </p>

          <div className="row" style={{ margin: '1rem 0' }}>
            <span className="code-box">{workspace.inviteCode}</span>
            <button type="button" className="secondary" onClick={() => void handleCopy()}>
              {copied ? 'Copiado' : 'Copiar código'}
            </button>
            <button type="button" className="primary" onClick={() => void onRefresh()}>
              Ya se unió — actualizar
            </button>
          </div>

          <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: '1.25rem 0' }} />

          <h3 style={{ marginBottom: '0.5rem' }}>¿Recibiste un código de tu pareja o institución?</h3>
          {error ? <div className="alert error">{error}</div> : null}
          {message ? <div className="alert success">{message}</div> : null}

          <form onSubmit={handleJoinOther} className="row" style={{ alignItems: 'flex-end' }}>
            <div className="field" style={{ flex: '1 1 220px', marginBottom: 0 }}>
              <label htmlFor="gate-join-code">Código de invitación</label>
              <input
                id="gate-join-code"
                name="inviteCode"
                type="text"
                autoCorrect="off"
                autoCapitalize="characters"
                spellCheck={false}
                required
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value)}
              />
            </div>
            <button type="submit" className="secondary" disabled={loading}>
              {loading ? 'Uniendo...' : 'Unirme con código'}
            </button>
          </form>
        </>
      )}
    </section>
  );
}
