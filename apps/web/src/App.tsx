import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, apiRequest, clearTokens, getStoredTokens, UNAUTHORIZED_EVENT } from './api';
import { AdminPanel } from './components/AdminPanel';
import { AuthView } from './components/AuthView';
import { GoalsPanel } from './components/GoalsPanel';
import { InstitutionPanel } from './components/InstitutionPanel';
import { LiveQuestBoard } from './components/LiveQuestBoard';
import { Modal } from './components/Modal';
import { NotificationBell } from './components/NotificationBell';
import { PairingGate } from './components/PairingGate';
import { ProfileSettingsPanel } from './components/ProfileSettingsPanel';
import { RewardsPanel } from './components/RewardsPanel';
import { WalletPanel } from './components/WalletPanel';
import { setGlobalSoundEnabled } from './lib/sound';
import { subscribeToasts, type StatusToast } from './lib/toast';
import { useRealtimeEvents } from './lib/useRealtimeEvents';
import type {
  AuthUser,
  LiveTimeQuestSession,
  NotificationItem,
  WorkspaceDetail,
  WorkspaceSummary,
} from './types';

type Tab = 'goals' | 'live' | 'rewards' | 'wallet' | 'institution' | 'profile' | 'admin';
type ThemeMode = 'system' | 'light' | 'dark';

const THEME_STORAGE_KEY = 'goldygoals_theme';

function getInitialTheme(): ThemeMode {
  const stored = localStorage.getItem(THEME_STORAGE_KEY);
  return stored === 'light' || stored === 'dark' ? stored : 'system';
}

export function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWid, setActiveWid] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkspaceDetail | null>(null);
  const [tab, setTab] = useState<Tab>('goals');
  const [loading, setLoading] = useState(true);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);

  useEffect(() => {
    if (theme === 'system') {
      delete document.documentElement.dataset.theme;
      localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      document.documentElement.dataset.theme = theme;
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  }, [theme]);

  const cycleTheme = () => {
    setTheme((prev) => (prev === 'system' ? 'dark' : prev === 'dark' ? 'light' : 'system'));
  };

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [toasts, setToasts] = useState<StatusToast[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [liveTick, setLiveTick] = useState(0);
  const [liveRunningCount, setLiveRunningCount] = useState(0);

  const [showJoinModal, setShowJoinModal] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [newCoupleName, setNewCoupleName] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await apiRequest<{ unreadCount: number; items: NotificationItem[] }>('/notifications');
      setNotifications(res.items);
      setUnreadCount(res.unreadCount);
    } catch {
      // ignore if logged out
    }
  }, []);

  const loadMe = useCallback(async () => {
    const { accessToken } = getStoredTokens();
    if (!accessToken) {
      setLoading(false);
      return;
    }
    try {
      const me = await apiRequest<{ user: AuthUser; workspaces: WorkspaceSummary[] }>('/auth/me');
      setUser(me.user);
      setGlobalSoundEnabled(me.user.soundEnabled ?? true);
      setWorkspaces(me.workspaces);
      setActiveWid((prev) => {
        if (prev && me.workspaces.some((w) => w.id === prev)) return prev;
        return me.workspaces[0]?.id ?? null;
      });
      if (me.user.platformRole === 'SUPER_ADMIN' && me.workspaces.length === 0) {
        setTab('admin');
      }
      await loadNotifications();
    } catch {
      clearTokens();
      setUser(null);
      setWorkspaces([]);
    } finally {
      setLoading(false);
    }
  }, [loadNotifications]);

  const loadWorkspaceDetail = useCallback(async (wid: string | null) => {
    if (!wid) {
      setDetail(null);
      return;
    }
    try {
      const d = await apiRequest<WorkspaceDetail>(`/workspaces/${wid}`);
      setDetail(d);
    } catch {
      setDetail(null);
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  useEffect(() => {
    const onUnauthorized = () => {
      setUser(null);
      setWorkspaces([]);
      setActiveWid(null);
      setDetail(null);
      setNotifications([]);
      setUnreadCount(0);
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  useEffect(() => {
    void loadWorkspaceDetail(activeWid);
  }, [activeWid, loadWorkspaceDetail]);

  useEffect(() => {
    if (!activeWid) {
      setLiveRunningCount(0);
      return;
    }
    apiRequest<LiveTimeQuestSession[]>(`/workspaces/${activeWid}/time-quest/live`)
      .then((list) => setLiveRunningCount(list.filter((s) => s.status === 'RUNNING').length))
      .catch(() => {});
  }, [activeWid, liveTick, refreshKey]);

  const refreshAll = useCallback(async () => {
    await loadMe();
    if (activeWid) {
      await loadWorkspaceDetail(activeWid);
    }
    setRefreshKey((k) => k + 1);
  }, [loadMe, activeWid, loadWorkspaceDetail]);

  const pushToast = useCallback((toast: StatusToast) => {
    setToasts((prev) => [toast, ...prev].slice(0, 5));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== toast.id));
    }, 5500);
  }, []);

  useEffect(() => {
    return subscribeToasts(pushToast);
  }, [pushToast]);

  useRealtimeEvents(user !== null, (evt) => {
    if (evt.type === 'TIME_QUEST_LIVE_UPDATE') {
      setLiveTick((k) => k + 1);
      if (evt.payload?.liveCheckRequested || evt.payload?.liveDecision) {
        pushToast({
          id: evt.id,
          kind: evt.payload?.liveDecision === 'APPROVED' ? 'success' : evt.payload?.liveDecision === 'REJECTED' ? 'error' : 'info',
          title: evt.title,
          message: evt.body,
        });
      }
      return;
    }
    pushToast({
      id: evt.id,
      kind: evt.type === 'COINS_RECEIVED' ? 'success' : 'info',
      title: evt.title,
      message: evt.body,
    });
    void refreshAll();
  });

  async function handleLogout() {
    const { refreshToken } = getStoredTokens();
    if (refreshToken) {
      await apiRequest('/auth/logout', { method: 'POST', body: { refreshToken } }).catch(() => {});
    }
    clearTokens();
    setUser(null);
    setWorkspaces([]);
    setActiveWid(null);
    setDetail(null);
    setNotifications([]);
    setUnreadCount(0);
  }

  async function handleJoinByCode(e: FormEvent) {
    e.preventDefault();
    setModalError(null);
    try {
      const res = await apiRequest<{ workspace: { id: string } }>('/workspaces/join', {
        method: 'POST',
        body: { inviteCode: joinCode.trim().toUpperCase() },
      });
      setShowJoinModal(false);
      setJoinCode('');
      await loadMe();
      setActiveWid(res.workspace.id);
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Código inválido');
    }
  }

  async function handleCreateCouple(e: FormEvent) {
    e.preventDefault();
    setModalError(null);
    try {
      const created = await apiRequest<{ id: string }>('/workspaces/couple', {
        method: 'POST',
        body: { name: newCoupleName },
      });
      setShowJoinModal(false);
      setNewCoupleName('');
      await loadMe();
      setActiveWid(created.id);
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'No se pudo crear el espacio');
    }
  }

  if (loading) {
    return (
      <div className="app-shell">
        <p className="muted">Cargando GoldyGoals...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        onSuccess={(u, ws) => {
          setUser(u);
          setGlobalSoundEnabled(u.soundEnabled ?? true);
          setWorkspaces(ws);
          setActiveWid(ws[0]?.id ?? null);
          if (u.platformRole === 'SUPER_ADMIN' && ws.length === 0) {
            setTab('admin');
          } else {
            setTab('goals');
          }
          void loadNotifications();
        }}
      />
    );
  }

  const activeSummary = workspaces.find((w) => w.id === activeWid) ?? null;
  const isBlockedGate =
    activeSummary &&
    ((activeSummary.type === 'COUPLE' && activeSummary.status === 'PENDING_PAIRING') ||
      activeSummary.membership.status === 'PENDING_APPROVAL');
  const isStaff =
    detail?.type === 'INSTITUTION' &&
    (detail.myMembership?.role === 'INSTITUTION_ADMIN' || detail.myMembership?.role === 'TEACHER');

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <img src="/logo.jpg" alt="Logo GoldyGoals" className="app-logo" />
          <span>GoldyGoals</span>
          {activeSummary ? (
            <span className="coin-pill">🪙 {activeSummary.membership.coinBalance} GoldyCoins</span>
          ) : null}
        </div>

        <div className="row">
          {workspaces.length > 0 ? (
            <select
              aria-label="Espacio activo"
              value={activeWid ?? ''}
              onChange={(e) => {
                setActiveWid(e.target.value);
                setTab('goals');
              }}
              style={{ width: 'auto', minWidth: '210px' }}
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.type === 'COUPLE' ? 'Pareja' : 'Institución'})
                </option>
              ))}
            </select>
          ) : null}

          <button type="button" className="secondary" onClick={() => setShowJoinModal(true)}>
            + Pareja / Código
          </button>

          <NotificationBell
            items={notifications}
            unreadCount={unreadCount}
            onRefresh={loadNotifications}
          />

          <button
            type="button"
            className="secondary"
            onClick={cycleTheme}
            title={`Tema: ${theme === 'system' ? 'Sistema' : theme === 'dark' ? 'Oscuro' : 'Claro'}`}
            aria-label={`Cambiar tema (actual: ${theme})`}
          >
            {theme === 'dark' ? '🌙' : theme === 'light' ? '☀️' : '🌓'}
          </button>

          <button
            type="button"
            className="secondary"
            onClick={() => setTab('profile')}
            title="Configurar perfil"
          >
            <span className="avatar-sm" style={{ width: '28px', height: '28px', fontSize: '0.72rem' }}>
              {user.avatarUrl ? (
                <img src={user.avatarUrl} alt={user.name} />
              ) : (
                user.name.slice(0, 2).toUpperCase()
              )}
            </span>
            <span>{user.name}</span>
          </button>

          <button type="button" className="secondary" onClick={() => void handleLogout()}>
            Salir
          </button>
        </div>
      </header>

      <nav className="tabs" aria-label="Navegación principal">
        {activeSummary && !isBlockedGate ? (
          <>
            <button
              type="button"
              className={`tab-btn ${tab === 'goals' ? 'selected' : ''}`}
              onClick={() => setTab('goals')}
            >
              Metas y Time Quest
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'live' ? 'selected' : ''}`}
              onClick={() => setTab('live')}
            >
              {liveRunningCount > 0 ? (
                <span className="live-dot" aria-hidden="true" style={{ marginRight: '0.4rem' }} />
              ) : null}
              📡 En Vivo{liveRunningCount > 0 ? ` (${liveRunningCount})` : ''}
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'rewards' ? 'selected' : ''}`}
              onClick={() => setTab('rewards')}
            >
              Premios
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'wallet' ? 'selected' : ''}`}
              onClick={() => setTab('wallet')}
            >
              Economía GoldyCoin
            </button>
            {isStaff ? (
              <button
                type="button"
                className={`tab-btn ${tab === 'institution' ? 'selected' : ''}`}
                onClick={() => setTab('institution')}
              >
                Gestión Institución
              </button>
            ) : null}
          </>
        ) : null}

        <button
          type="button"
          className={`tab-btn ${tab === 'profile' ? 'selected' : ''}`}
          onClick={() => setTab('profile')}
        >
          Perfil y Config
        </button>

        {user.platformRole === 'SUPER_ADMIN' ? (
          <button
            type="button"
            className={`tab-btn ${tab === 'admin' ? 'selected' : ''}`}
            onClick={() => setTab('admin')}
          >
            Admin Plataforma
          </button>
        ) : null}
      </nav>

      {tab === 'profile' ? (
        <ProfileSettingsPanel
          user={user}
          workspace={detail}
          onProfileUpdated={(updated) => {
            setUser(updated);
            void refreshAll();
          }}
        />
      ) : tab === 'admin' && user.platformRole === 'SUPER_ADMIN' ? (
        <AdminPanel onWorkspaceChanged={refreshAll} />
      ) : activeSummary && isBlockedGate ? (
        <PairingGate workspace={activeSummary} onRefresh={refreshAll} />
      ) : detail ? (
        <>
          {tab === 'goals' ? (
            <GoalsPanel
              workspace={detail}
              refreshKey={refreshKey}
              liveTick={liveTick}
              onOpenLive={() => setTab('live')}
              onWalletUpdated={refreshAll}
            />
          ) : null}
          {tab === 'live' ? (
            <LiveQuestBoard
              workspace={detail}
              liveTick={liveTick}
              onRunningCountChange={setLiveRunningCount}
            />
          ) : null}
          {tab === 'rewards' ? (
            <RewardsPanel workspace={detail} refreshKey={refreshKey} onWalletUpdated={refreshAll} />
          ) : null}
          {tab === 'wallet' ? <WalletPanel workspace={detail} refreshKey={refreshKey} /> : null}
          {tab === 'institution' && isStaff ? (
            <InstitutionPanel workspace={detail} onRefresh={refreshAll} />
          ) : null}
        </>
      ) : (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            {user.platformRole === 'SUPER_ADMIN'
              ? 'Usa la pestaña "Admin Plataforma" para crear instituciones.'
              : 'Crea un espacio de pareja o únete con un código de invitación.'}
          </p>
        </div>
      )}

      <div className="toast-stack" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`toast alert ${t.kind}`}
            role={t.kind === 'error' ? 'alert' : 'status'}
          >
            <div>
              {t.title ? <div style={{ fontWeight: 800, marginBottom: '0.15rem' }}>{t.title}</div> : null}
              <div>{t.message}</div>
            </div>
            <button
              type="button"
              className="secondary"
              aria-label="Cerrar notificación"
              style={{ minHeight: '28px', padding: '0.1rem 0.45rem', fontSize: '0.8rem', flexShrink: 0 }}
              onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
            >
              ✕
            </button>
          </div>
        ))}
      </div>

      <Modal
        open={showJoinModal}
        title="Unirme con código o crear nueva pareja"
        onClose={() => {
          setShowJoinModal(false);
          setModalError(null);
        }}
      >
        {modalError ? <div className="alert error">{modalError}</div> : null}

        <form onSubmit={handleJoinByCode} style={{ marginBottom: '1.25rem' }}>
          <h3 style={{ marginTop: 0 }}>Unirme con código de invitación</h3>
          <div className="field">
            <label htmlFor="modal-join-code">Código (pareja o institución)</label>
            <input
              id="modal-join-code"
              required
              autoCorrect="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
            />
          </div>
          <button type="submit" className="primary">
            Unirme
          </button>
        </form>

        <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: '1rem 0' }} />

        <form onSubmit={handleCreateCouple}>
          <h3 style={{ marginTop: 0 }}>Crear nuevo espacio en pareja</h3>
          <div className="field">
            <label htmlFor="modal-couple-name">Nombre del espacio</label>
            <input
              id="modal-couple-name"
              required
              minLength={2}
              value={newCoupleName}
              onChange={(e) => setNewCoupleName(e.target.value)}
            />
          </div>
          <button type="submit" className="secondary">
            Crear pareja
          </button>
        </form>
      </Modal>
    </div>
  );
}
