import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../api';
import { playSound } from '../lib/sound';
import { showToast } from '../lib/toast';
import type {
  GoalDifficulty,
  LiveTimeQuestSession,
  TimeQuestItem,
  WorkspaceDetail,
} from '../types';

interface LiveQuestBoardProps {
  workspace: WorkspaceDetail;
  liveTick?: number;
  onRunningCountChange?: (count: number) => void;
}

const DIFFICULTY_LABELS: Record<GoalDifficulty, { label: string; icon: string }> = {
  COMMON: { label: 'Común', icon: '⚪' },
  MEDIUM: { label: 'Media', icon: '🟠' },
  HARD: { label: 'Difícil', icon: '🔴' },
};

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function phaseKindLabel(kind: TimeQuestItem['kind']): string {
  switch (kind) {
    case 'TIMER':
      return 'Temporizador';
    case 'QUIZ':
      return 'Cuestionario';
    case 'EVIDENCE':
      return 'Evidencia';
    case 'LIVE_TEST':
      return 'Prueba en vivo';
    default:
      return 'Checklist';
  }
}

export function LiveQuestBoard({
  workspace,
  liveTick = 0,
  onRunningCountChange,
}: LiveQuestBoardProps) {
  const [sessions, setSessions] = useState<LiveTimeQuestSession[]>([]);
  const [noteByKey, setNoteByKey] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadLiveSessions = useCallback(async () => {
    try {
      const list = await apiRequest<LiveTimeQuestSession[]>(
        `/workspaces/${workspace.id}/time-quest/live`,
      );
      setSessions(list);
      onRunningCountChange?.(list.filter((s) => s.status === 'RUNNING').length);
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'No se pudo cargar el modo en vivo');
    }
  }, [workspace.id, onRunningCountChange]);

  useEffect(() => {
    void loadLiveSessions();
  }, [loadLiveSessions, liveTick]);

  const runningSessions = sessions.filter((s) => s.status === 'RUNNING');
  const recentSessions = sessions.filter((s) => s.status !== 'RUNNING');

  useEffect(() => {
    if (runningSessions.length === 0) return;
    const clock = window.setInterval(() => setNowMs(Date.now()), 1000);
    const fallbackSync = window.setInterval(() => {
      void loadLiveSessions();
    }, 10_000);
    return () => {
      window.clearInterval(clock);
      window.clearInterval(fallbackSync);
    };
  }, [runningSessions.length, loadLiveSessions]);

  async function handleDecision(
    session: LiveTimeQuestSession,
    itemId: string,
    decision: 'APPROVED' | 'REJECTED',
  ) {
    const key = `${session.sessionId}:${itemId}`;
    setBusyKey(key);
    try {
      await apiRequest(
        `/workspaces/${workspace.id}/goals/${session.goalId}/time-quest/${session.sessionId}/live-decision`,
        {
          method: 'POST',
          body: {
            itemId,
            decision,
            note: noteByKey[key]?.trim() || undefined,
          },
        },
      );
      playSound(decision === 'APPROVED' ? 'coin_received' : 'quest_fail');
      showToast(
        decision === 'APPROVED' ? 'success' : 'info',
        decision === 'APPROVED'
          ? `Fase aprobada para ${session.participantName}. Puede continuar.`
          : `Fase marcada como no aprobada para ${session.participantName}.`,
      );
      setNoteByKey((prev) => ({ ...prev, [key]: '' }));
      await loadLiveSessions();
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'No se pudo registrar la evaluación');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <section>
      <div className="between" style={{ marginBottom: '1rem' }}>
        <div>
          <h2 style={{ margin: 0 }}>
            <span className="live-dot" aria-hidden="true" style={{ marginRight: '0.5rem' }} />
            Modo en Vivo — Progreso de Metas y Pruebas
          </h2>
          <p className="muted" style={{ margin: 0 }}>
            Observa en tiempo real en qué fase está cada participante y aprueba manualmente las pruebas en vivo.
          </p>
        </div>
        <button type="button" className="secondary" onClick={() => void loadLiveSessions()}>
          Actualizar ahora
        </button>
      </div>

      {runningSessions.length === 0 ? (
        <div className="card" style={{ marginBottom: '1.25rem' }}>
          <p className="muted" style={{ margin: 0 }}>
            No hay ningún Time Quest ejecutándose en este momento. Cuando alguien inicie un Time Quest,
            su progreso fase por fase aparecerá aquí al instante.
          </p>
        </div>
      ) : (
        <div className="grid" style={{ marginBottom: '1.5rem' }}>
          {runningSessions.map((session) => {
            const items = session.questPayload?.items ?? [];
            const sequential = session.questPayload?.sequential ?? true;
            const completed = session.liveState.completedItemIds;
            const completedCount = items.filter((it) => completed.includes(it.id)).length;
            const pct = items.length > 0 ? Math.round((completedCount / items.length) * 100) : 0;
            const diffMeta = DIFFICULTY_LABELS[session.goalDifficulty ?? 'COMMON'];
            const activeItem =
              items.find((it) => it.id === session.liveState.currentItemId) ??
              items.find((it) => !completed.includes(it.id)) ??
              items[items.length - 1];
            const elapsedSec = Math.max(
              0,
              Math.floor((nowMs - new Date(session.startedAt).getTime()) / 1000),
            );

            return (
              <article
                key={session.sessionId}
                className={`card difficulty-${session.goalDifficulty ?? 'COMMON'}`}
              >
                <div className="between" style={{ marginBottom: '0.6rem' }}>
                  <div className="row" style={{ gap: '0.55rem' }}>
                    <span className="avatar-sm" style={{ width: '34px', height: '34px' }}>
                      {session.participantAvatarUrl ? (
                        <img src={session.participantAvatarUrl} alt={session.participantName} />
                      ) : (
                        session.participantName.slice(0, 2).toUpperCase()
                      )}
                    </span>
                    <div>
                      <strong>{session.participantName}</strong>
                      <div className="muted" style={{ fontSize: '0.84rem' }}>
                        {session.goalTitle}
                      </div>
                    </div>
                  </div>
                  <div className="row" style={{ gap: '0.35rem' }}>
                    <span className="badge rejected">
                      <span className="live-dot" aria-hidden="true" style={{ marginRight: '0.3rem' }} />
                      EN VIVO
                    </span>
                    <span className={`badge difficulty-badge-${session.goalDifficulty ?? 'COMMON'}`}>
                      {diffMeta.icon} {diffMeta.label}
                    </span>
                    <span className="badge gold">🪙 +{session.rewardCoins}</span>
                  </div>
                </div>

                <div className="between" style={{ fontSize: '0.88rem', marginBottom: '0.35rem' }}>
                  <span>
                    Fase actual:{' '}
                    <strong>{activeItem ? activeItem.title : 'Finalizando'}</strong>
                  </span>
                  <span className="muted">
                    {completedCount}/{items.length} fases · ⏱️ {formatClock(elapsedSec)}
                  </span>
                </div>

                <div className="progress-bar" aria-label={`Progreso ${pct}%`}>
                  <div style={{ width: `${pct}%` }} />
                </div>

                <div className="phase-stepper" aria-live="polite">
                  {items.map((item, idx) => {
                    const done = completed.includes(item.id);
                    const unlocked = !sequential || idx === 0 || completed.includes(items[idx - 1].id);
                    const isCurrent =
                      !done && (session.liveState.currentItemId === item.id || unlocked);
                    const liveEntry = session.liveState.liveCheckStatus[item.id];
                    const isRunningTimer =
                      item.kind === 'TIMER' &&
                      session.liveState.activeTimerItemId === item.id &&
                      session.liveState.activeTimerEndsAt;
                    const timerRemaining = isRunningTimer
                      ? Math.max(
                          0,
                          Math.ceil(
                            (new Date(session.liveState.activeTimerEndsAt!).getTime() - nowMs) / 1000,
                          ),
                        )
                      : null;

                    const stepClass = done
                      ? 'done'
                      : item.kind === 'LIVE_TEST' && unlocked && !done
                        ? 'waiting-live'
                        : isCurrent
                          ? 'current'
                          : '';

                    const evalKey = `${session.sessionId}:${item.id}`;

                    return (
                      <div key={item.id} className={`phase-step ${stepClass}`}>
                        <div className="between">
                          <div>
                            <strong>
                              {idx + 1}. {item.title}
                            </strong>{' '}
                            <span className="badge">{phaseKindLabel(item.kind)}</span>
                          </div>
                          <div>
                            {done ? (
                              <span className="badge approved">✓ Completada</span>
                            ) : timerRemaining !== null ? (
                              <span className="badge pending">⏱️ {formatClock(timerRemaining)}</span>
                            ) : item.kind === 'LIVE_TEST' && unlocked ? (
                              <span className="badge pending">
                                {liveEntry?.status === 'REJECTED'
                                  ? 'Repasando (no aprobada)'
                                  : 'Esperando tu aprobación'}
                              </span>
                            ) : isCurrent ? (
                              <span className="badge info">▶ En curso</span>
                            ) : (
                              <span className="badge">🔒 Bloqueada</span>
                            )}
                          </div>
                        </div>

                        {item.kind === 'LIVE_TEST' && liveEntry?.note ? (
                          <div style={{ fontSize: '0.84rem', marginTop: '0.35rem' }}>
                            <strong>Nota:</strong> {liveEntry.note}
                          </div>
                        ) : null}

                        {item.kind === 'LIVE_TEST' && session.canEvaluateLive && unlocked && !done ? (
                          <div className="live-eval-box">
                            <div className="field" style={{ marginBottom: '0.5rem' }}>
                              <label htmlFor={`live-note-${evalKey}`}>
                                Observación para {session.participantName} (opcional)
                              </label>
                              <input
                                id={`live-note-${evalKey}`}
                                placeholder="Ej: Excelente explicación / falta repasar..."
                                value={noteByKey[evalKey] ?? ''}
                                onChange={(e) =>
                                  setNoteByKey((prev) => ({ ...prev, [evalKey]: e.target.value }))
                                }
                              />
                            </div>
                            <div className="row">
                              <button
                                type="button"
                                className="success"
                                disabled={busyKey === evalKey}
                                onClick={() => void handleDecision(session, item.id, 'APPROVED')}
                              >
                                ✓ Aprobar fase y continuar
                              </button>
                              <button
                                type="button"
                                className="danger"
                                disabled={busyKey === evalKey}
                                onClick={() => void handleDecision(session, item.id, 'REJECTED')}
                              >
                                ✕ No aprobar aún
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {recentSessions.length > 0 ? (
        <div className="card">
          <h3 style={{ marginBottom: '0.75rem' }}>Historial reciente de sesiones</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Participante</th>
                  <th>Meta</th>
                  <th>Estado</th>
                  <th>Fases</th>
                  <th>Duración</th>
                </tr>
              </thead>
              <tbody>
                {recentSessions.map((s) => {
                  const total = s.questPayload?.items.length ?? 0;
                  const doneCount = s.liveState.completedItemIds.length;
                  return (
                    <tr key={s.sessionId}>
                      <td>{s.participantName}</td>
                      <td>
                        {s.goalTitle}
                        {s.failReason ? (
                          <div className="muted" style={{ fontSize: '0.8rem' }}>
                            {s.failReason}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            s.status === 'COMPLETED'
                              ? 'approved'
                              : s.status === 'FAILED'
                                ? 'rejected'
                                : 'pending'
                          }`}
                        >
                          {s.status}
                        </span>
                      </td>
                      <td>
                        {doneCount}/{total}
                      </td>
                      <td>{formatClock(s.elapsedSeconds)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
