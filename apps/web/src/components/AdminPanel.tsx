import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, apiRequest } from '../api';
import type { InstitutionAdminSummary } from '../types';

interface AdminPanelProps {
  onWorkspaceChanged: () => Promise<void>;
}

export function AdminPanel({ onWorkspaceChanged }: AdminPanelProps) {
  const [institutions, setInstitutions] = useState<InstitutionAdminSummary[]>([]);
  const [name, setName] = useState('');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function loadInstitutions() {
    try {
      const list = await apiRequest<InstitutionAdminSummary[]>('/admin/institutions');
      setInstitutions(list);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error cargando instituciones');
    }
  }

  useEffect(() => {
    void loadInstitutions();
  }, []);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    try {
      const created = await apiRequest<{ name: string; inviteCode: string }>('/admin/institutions', {
        method: 'POST',
        body: {
          name,
          adminName,
          adminEmail,
          adminPassword: adminPassword || undefined,
        },
      });
      setName('');
      setAdminName('');
      setAdminEmail('');
      setAdminPassword('');
      setSuccess(`Institución "${created.name}" creada. Código de invitación: ${created.inviteCode}`);
      await loadInstitutions();
      await onWorkspaceChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo crear la institución');
    }
  }

  async function toggleStatus(inst: InstitutionAdminSummary) {
    const nextStatus = inst.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    try {
      await apiRequest(`/admin/institutions/${inst.id}/status`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      await loadInstitutions();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo actualizar el estado');
    }
  }

  return (
    <section className="grid" style={{ gridTemplateColumns: 'minmax(280px, 380px) 1fr' }}>
      <div className="card">
        <h2 style={{ marginBottom: '0.75rem' }}>Crear institución</h2>
        {error ? <div className="alert error">{error}</div> : null}
        {success ? <div className="alert success">{success}</div> : null}

        <form onSubmit={handleCreate}>
          <div className="field">
            <label htmlFor="inst-name">Nombre de la institución</label>
            <input
              id="inst-name"
              name="name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="inst-admin-name">Nombre del administrador</label>
            <input
              id="inst-admin-name"
              name="adminName"
              type="text"
              required
              value={adminName}
              onChange={(e) => setAdminName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="inst-admin-email">Email del administrador</label>
            <input
              id="inst-admin-email"
              name="adminEmail"
              type="email"
              required
              value={adminEmail}
              onChange={(e) => setAdminEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="inst-admin-pass">Contraseña inicial (si es usuario nuevo)</label>
            <input
              id="inst-admin-pass"
              name="adminPassword"
              type="password"
              minLength={6}
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
            />
          </div>
          <button type="submit" className="primary" style={{ width: '100%' }}>
            Crear institución
          </button>
        </form>
      </div>

      <div className="card">
        <h2 style={{ marginBottom: '0.75rem' }}>Instituciones registradas ({institutions.length})</h2>
        {institutions.length === 0 ? (
          <p className="muted">No hay instituciones creadas todavía.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Institución</th>
                  <th>Código</th>
                  <th>Miembros</th>
                  <th>Pendientes</th>
                  <th>Cursos</th>
                  <th>Estado</th>
                  <th>Acción</th>
                </tr>
              </thead>
              <tbody>
                {institutions.map((inst) => (
                  <tr key={inst.id}>
                    <td>{inst.name}</td>
                    <td>
                      <code>{inst.inviteCode}</code>
                    </td>
                    <td>{inst.activeMembers}</td>
                    <td>{inst.pendingApprovals}</td>
                    <td>{inst.groupsCount}</td>
                    <td>
                      <span className={`badge ${inst.status === 'ACTIVE' ? 'active' : 'rejected'}`}>
                        {inst.status}
                      </span>
                    </td>
                    <td>
                      <button type="button" className="secondary" onClick={() => void toggleStatus(inst)}>
                        {inst.status === 'ACTIVE' ? 'Suspender' : 'Activar'}
                      </button>
                    </td>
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
