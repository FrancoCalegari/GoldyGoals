import { useState, type FormEvent } from 'react';
import { ApiError, apiRequest, saveTokens } from '../api';
import type { AuthUser, WorkspaceSummary } from '../types';

interface AuthViewProps {
  onSuccess: (user: AuthUser, workspaces: WorkspaceSummary[]) => void;
}

export function AuthView({ onSuccess }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const endpoint = mode === 'login' ? '/auth/login' : '/auth/register';
      const body =
        mode === 'login'
          ? { email, password, deviceLabel: 'Web MVP' }
          : {
              name,
              email,
              password,
              inviteCode: inviteCode.trim() ? inviteCode.trim().toUpperCase() : undefined,
              workspaceName: workspaceName.trim() || undefined,
              deviceLabel: 'Web MVP',
            };

      const res = await apiRequest<{
        user: AuthUser;
        workspaces: WorkspaceSummary[];
        accessToken: string;
        refreshToken: string;
      }>(endpoint, { method: 'POST', body, skipAuth: true });

      saveTokens(res.accessToken, res.refreshToken);
      onSuccess(res.user, res.workspaces);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error inesperado al autenticar');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-wrap">
      <div className="card">
        <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
          <img src="/logo.jpg" alt="Logo GoldyGoals" className="app-logo-hero" />
          <span className="coin-pill">GoldyGoals</span>
          <h1 style={{ margin: '0.65rem 0 0.25rem', fontSize: '1.55rem' }}>
            {mode === 'login' ? 'Iniciar sesión' : 'Crear cuenta'}
          </h1>
          <p className="muted" style={{ margin: 0 }}>
            {mode === 'login'
              ? 'Accede a tu espacio en pareja o institución educativa'
              : 'Por defecto crearás un espacio en pareja (2 cuentas requeridas) o puedes unirte con código.'}
          </p>
        </div>

        <div className="tabs" style={{ justifyContent: 'center' }}>
          <button
            type="button"
            className={`tab-btn ${mode === 'login' ? 'selected' : ''}`}
            onClick={() => {
              setMode('login');
              setError(null);
            }}
          >
            Iniciar sesión
          </button>
          <button
            type="button"
            className={`tab-btn ${mode === 'register' ? 'selected' : ''}`}
            onClick={() => {
              setMode('register');
              setError(null);
            }}
          >
            Registrarse
          </button>
        </div>

        {error ? (
          <div className="alert error" role="alert">
            {error}
          </div>
        ) : null}

        <form onSubmit={handleSubmit}>
          {mode === 'register' ? (
            <div className="field">
              <label htmlFor="auth-name">Nombre completo</label>
              <input
                id="auth-name"
                name="name"
                type="text"
                autoComplete="name"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="auth-email">Correo electrónico</label>
            <input
              id="auth-email"
              name="email"
              type="email"
              autoComplete={mode === 'login' ? 'username' : 'email'}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="field">
            <div className="between">
              <label htmlFor="auth-password">Contraseña</label>
              <button
                type="button"
                className="secondary"
                style={{ minHeight: '32px', padding: '0.2rem 0.6rem', fontSize: '0.82rem' }}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((prev) => !prev)}
              >
                {showPassword ? 'Ocultar' : 'Mostrar'}
              </button>
            </div>
            <input
              id="auth-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {mode === 'register' ? (
            <>
              <div className="field">
                <label htmlFor="auth-invite">Código de invitación (opcional: pareja o institución)</label>
                <input
                  id="auth-invite"
                  name="inviteCode"
                  type="text"
                  autoCorrect="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  placeholder="Ej: ABCD2345"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                />
              </div>

              {!inviteCode.trim() ? (
                <div className="field">
                  <label htmlFor="auth-ws-name">Nombre de tu espacio pareja (opcional)</label>
                  <input
                    id="auth-ws-name"
                    name="workspaceName"
                    type="text"
                    placeholder="Ej: Metas de Ana y Luis"
                    value={workspaceName}
                    onChange={(e) => setWorkspaceName(e.target.value)}
                  />
                </div>
              ) : null}
            </>
          ) : null}

          <button type="submit" className="primary" style={{ width: '100%' }} disabled={submitting}>
            {submitting ? 'Procesando...' : mode === 'login' ? 'Entrar' : 'Crear cuenta'}
          </button>
        </form>

        <p className="muted" style={{ marginTop: '1rem', fontSize: '0.82rem', textAlign: 'center' }}>
          API OpenAPI disponible en <a href="/docs" target="_blank" rel="noreferrer">/docs</a> para futura app cliente.
        </p>
      </div>
    </main>
  );
}
