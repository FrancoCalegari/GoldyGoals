import { useState, type FormEvent } from 'react';
import { ApiError, apiRequest } from '../api';
import type { GroupItem, WorkspaceDetail } from '../types';

interface InstitutionPanelProps {
  workspace: WorkspaceDetail;
  onRefresh: () => Promise<void>;
}

export function InstitutionPanel({ workspace, onRefresh }: InstitutionPanelProps) {
  const [groupKind, setGroupKind] = useState<GroupItem['kind']>('COURSE');
  const [groupName, setGroupName] = useState('');
  const [groupDesc, setGroupDesc] = useState('');

  // Provision single or batch
  const [provName, setProvName] = useState('');
  const [provEmail, setProvEmail] = useState('');
  const [provPassword, setProvPassword] = useState('');
  const [provRole, setProvRole] = useState<'STUDENT' | 'TEACHER'>('STUDENT');
  const [provGroupId, setProvGroupId] = useState('');

  // Enroll existing member
  const [enrollGroupId, setEnrollGroupId] = useState(workspace.groups[0]?.id ?? '');
  const [enrollMemberId, setEnrollMemberId] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const myRole = workspace.myMembership?.role;
  const isAdmin = myRole === 'INSTITUTION_ADMIN';
  const pendingMembers = workspace.members.filter((m) => m.status === 'PENDING_APPROVAL');
  const activeMembers = workspace.members.filter((m) => m.status === 'ACTIVE');

  async function handleCreateGroup(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${workspace.id}/groups`, {
        method: 'POST',
        body: { kind: groupKind, name: groupName, description: groupDesc },
      });
      setGroupName('');
      setGroupDesc('');
      setNotice('Curso/taller creado.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo crear el grupo');
    }
  }

  async function handleMemberStatus(memberId: string, status: 'ACTIVE' | 'REJECTED') {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${workspace.id}/members/${memberId}/status`, {
        method: 'PATCH',
        body: { status },
      });
      setNotice(status === 'ACTIVE' ? 'Ingreso aprobado.' : 'Solicitud rechazada.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error actualizando solicitud');
    }
  }

  async function handleProvision(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${workspace.id}/members/provision`, {
        method: 'POST',
        body: {
          members: [
            {
              name: provName,
              email: provEmail,
              password: provPassword,
              role: provRole,
              groupIds: provGroupId ? [provGroupId] : undefined,
            },
          ],
        },
      });
      setProvName('');
      setProvEmail('');
      setProvPassword('');
      setNotice('Cuenta creada y vinculada directamente.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo crear la cuenta');
    }
  }

  async function handleEnroll(e: FormEvent) {
    e.preventDefault();
    if (!enrollGroupId || !enrollMemberId) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${workspace.id}/groups/${enrollGroupId}/members`, {
        method: 'POST',
        body: { memberId: enrollMemberId },
      });
      setNotice('Miembro inscrito al grupo.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo inscribir');
    }
  }

  return (
    <section>
      <div className="card" style={{ marginBottom: '1rem' }}>
        <div className="between">
          <div>
            <h2 style={{ margin: 0 }}>{workspace.name}</h2>
            <p className="muted" style={{ margin: '0.25rem 0 0' }}>
              Código de vinculación para estudiantes que se registren por su cuenta (requiere aprobación):
            </p>
          </div>
          <span className="code-box">{workspace.inviteCode}</span>
        </div>
      </div>

      {error ? <div className="alert error">{error}</div> : null}
      {notice ? <div className="alert success">{notice}</div> : null}

      {isAdmin && pendingMembers.length > 0 ? (
        <div className="card" style={{ marginBottom: '1rem', borderColor: '#f59e0b' }}>
          <h3 style={{ marginBottom: '0.6rem' }}>
            Solicitudes de estudiantes pendientes de aprobación ({pendingMembers.length})
          </h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>Email</th>
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {pendingMembers.map((m) => (
                  <tr key={m.id}>
                    <td>{m.name}</td>
                    <td>{m.email}</td>
                    <td>
                      <div className="row">
                        <button
                          type="button"
                          className="success"
                          onClick={() => void handleMemberStatus(m.id, 'ACTIVE')}
                        >
                          Aprobar
                        </button>
                        <button
                          type="button"
                          className="danger"
                          onClick={() => void handleMemberStatus(m.id, 'REJECTED')}
                        >
                          Rechazar
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="grid" style={{ marginBottom: '1rem' }}>
        <div className="card">
          <h3 style={{ marginBottom: '0.75rem' }}>Crear curso / taller / materia / evento</h3>
          <form onSubmit={handleCreateGroup}>
            <div className="field">
              <label htmlFor="grp-kind">Categoría</label>
              <select
                id="grp-kind"
                value={groupKind}
                onChange={(e) => setGroupKind(e.target.value as GroupItem['kind'])}
              >
                <option value="COURSE">Curso (COURSE)</option>
                <option value="WORKSHOP">Taller (WORKSHOP)</option>
                <option value="SUBJECT">Materia (SUBJECT)</option>
                <option value="EVENT">Evento (EVENT)</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="grp-name">Nombre</label>
              <input
                id="grp-name"
                required
                minLength={2}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="grp-desc">Descripción</label>
              <input
                id="grp-desc"
                value={groupDesc}
                onChange={(e) => setGroupDesc(e.target.value)}
              />
            </div>
            <button type="submit" className="primary" style={{ width: '100%' }}>
              Crear
            </button>
          </form>
        </div>

        {isAdmin ? (
          <div className="card">
            <h3 style={{ marginBottom: '0.75rem' }}>Crear cuenta ya vinculada (Estudiante / Docente)</h3>
            <form onSubmit={handleProvision}>
              <div className="field">
                <label htmlFor="prov-role">Rol</label>
                <select
                  id="prov-role"
                  value={provRole}
                  onChange={(e) => setProvRole(e.target.value as 'STUDENT' | 'TEACHER')}
                >
                  <option value="STUDENT">Estudiante</option>
                  <option value="TEACHER">Docente</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="prov-name">Nombre</label>
                <input
                  id="prov-name"
                  required
                  value={provName}
                  onChange={(e) => setProvName(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="prov-email">Email</label>
                <input
                  id="prov-email"
                  type="email"
                  required
                  value={provEmail}
                  onChange={(e) => setProvEmail(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="prov-pass">Contraseña inicial</label>
                <input
                  id="prov-pass"
                  type="password"
                  required
                  minLength={6}
                  value={provPassword}
                  onChange={(e) => setProvPassword(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="prov-grp">Inscribir en curso/taller (opcional)</label>
                <select
                  id="prov-grp"
                  value={provGroupId}
                  onChange={(e) => setProvGroupId(e.target.value)}
                >
                  <option value="">Ninguno por ahora</option>
                  {workspace.groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" className="primary" style={{ width: '100%' }}>
                Crear y vincular
              </button>
            </form>
          </div>
        ) : null}

        <div className="card">
          <h3 style={{ marginBottom: '0.75rem' }}>Inscribir miembro a curso / taller</h3>
          <form onSubmit={handleEnroll}>
            <div className="field">
              <label htmlFor="enr-grp">Curso / Taller</label>
              <select
                id="enr-grp"
                required
                value={enrollGroupId}
                onChange={(e) => setEnrollGroupId(e.target.value)}
              >
                <option value="">Selecciona un grupo...</option>
                {workspace.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.kind})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="enr-mem">Miembro activo</label>
              <select
                id="enr-mem"
                required
                value={enrollMemberId}
                onChange={(e) => setEnrollMemberId(e.target.value)}
              >
                <option value="">Selecciona un miembro...</option>
                {activeMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.role})
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className="secondary" style={{ width: '100%' }}>
              Inscribir
            </button>
          </form>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginBottom: '0.75rem' }}>Cursos, talleres y eventos ({workspace.groups.length})</h3>
        {workspace.groups.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            Sin cursos o talleres creados todavía.
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Tipo</th>
                  <th>Nombre</th>
                  <th>Descripción</th>
                  <th>Código</th>
                </tr>
              </thead>
              <tbody>
                {workspace.groups.map((g) => (
                  <tr key={g.id}>
                    <td>
                      <span className="badge info">{g.kind}</span>
                    </td>
                    <td>{g.name}</td>
                    <td>{g.description || '—'}</td>
                    <td>
                      <code>{g.joinCode}</code>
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
