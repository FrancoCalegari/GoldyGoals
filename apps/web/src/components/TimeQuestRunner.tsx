import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../api';
import { playSound } from '../lib/sound';
import type { GoalItem } from '../types';
import { Modal } from './Modal';

interface TimeQuestRunnerProps {
  workspaceId: string;
  goal: GoalItem | null;
  onClose: () => void;
  onCompleted: () => Promise<void>;
}

function formatSeconds(total: number): string {
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function TimeQuestRunner({ workspaceId, goal, onClose, onCompleted }: TimeQuestRunnerProps) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [status, setStatus] = useState<'IDLE' | 'RUNNING' | 'FAILED' | 'STOPPED' | 'COMPLETED'>('IDLE');
  const [completedIds, setCompletedIds] = useState<string[]>([]);
  const [activeTimerId, setActiveTimerId] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [graceLeft, setGraceLeft] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failReason, setFailReason] = useState<string | null>(null);

  const sessionRef = useRef<string | null>(null);
  const statusRef = useRef(status);
  statusRef.current = status;
  sessionRef.current = sessionId;

  const quest = goal?.questPayload ?? null;
  const strictFocus = quest?.strictFocus ?? true;
  const graceSeconds = quest?.graceSeconds ?? 0;

  const abortSession = useCallback(
    async (outcome: 'STOPPED' | 'FAILED', reason?: string) => {
      const sid = sessionRef.current;
      if (!goal || !sid || statusRef.current !== 'RUNNING') return;

      statusRef.current = outcome;
      setStatus(outcome);
      setActiveTimerId(null);
      setGraceLeft(null);
      if (reason) setFailReason(reason);

      playSound(outcome === 'FAILED' ? 'quest_fail' : 'quest_stop');

      try {
        await apiRequest(`/workspaces/${workspaceId}/goals/${goal.id}/time-quest/${sid}/abort`, {
          method: 'POST',
          body: { outcome, failReason: reason },
        });
      } catch {
        // best effort abort
      }
    },
    [goal, workspaceId],
  );

  // Reset state when goal changes
  useEffect(() => {
    setSessionId(null);
    setStatus('IDLE');
    setCompletedIds([]);
    setActiveTimerId(null);
    setSecondsLeft(0);
    setGraceLeft(null);
    setNote('');
    setError(null);
    setFailReason(null);
  }, [goal?.id]);

  // Screen wake lock while running
  useEffect(() => {
    if (status !== 'RUNNING') return;
    let wakeLock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (nav.wakeLock) {
      void nav.wakeLock
        .request('screen')
        .then((lock) => {
          wakeLock = lock;
        })
        .catch(() => {});
    }
    return () => {
      if (wakeLock) void wakeLock.release().catch(() => {});
    };
  }, [status]);

  // Countdown tick for active TIMER item
  useEffect(() => {
    if (status !== 'RUNNING' || !activeTimerId) return;
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(id);
          setCompletedIds((ids) => (ids.includes(activeTimerId) ? ids : [...ids, activeTimerId]));
          setActiveTimerId(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [status, activeTimerId]);

  // Strict focus enforcement while timer is running
  useEffect(() => {
    if (status !== 'RUNNING' || !activeTimerId || !strictFocus) return;

    let graceInterval: number | null = null;

    const triggerFocusLoss = (reason: string) => {
      if (graceSeconds <= 0) {
        void abortSession('FAILED', reason);
        return;
      }
      if (graceInterval !== null) return;
      setGraceLeft(graceSeconds);
      graceInterval = window.setInterval(() => {
        setGraceLeft((prev) => {
          if (prev === null) return null;
          if (prev <= 1) {
            if (graceInterval !== null) window.clearInterval(graceInterval);
            graceInterval = null;
            void abortSession('FAILED', reason);
            return null;
          }
          return prev - 1;
        });
      }, 1000);
    };

    const clearGrace = () => {
      if (graceInterval !== null) {
        window.clearInterval(graceInterval);
        graceInterval = null;
      }
      setGraceLeft(null);
    };

    const onVisibility = () => {
      if (document.hidden) {
        triggerFocusLoss('Se cambió de pestaña o se minimizó la ventana durante el temporizador.');
      } else {
        clearGrace();
      }
    };

    const onBlur = () => {
      triggerFocusLoss('La ventana perdió el foco durante el temporizador.');
    };

    const onFocus = () => {
      if (!document.hidden) clearGrace();
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      clearGrace();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [status, activeTimerId, strictFocus, graceSeconds, abortSession]);

  async function handleStart() {
    if (!goal || !quest) return;
    setError(null);
    setFailReason(null);
    try {
      const res = await apiRequest<{ sessionId: string }>(
        `/workspaces/${workspaceId}/goals/${goal.id}/time-quest/start`,
        { method: 'POST', body: {} },
      );
      setSessionId(res.sessionId);
      setCompletedIds([]);
      setStatus('RUNNING');
      playSound('quest_start');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo iniciar Time Quest');
    }
  }

  async function handleFinish() {
    if (!goal || !sessionId) return;
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspaceId}/goals/${goal.id}/time-quest/${sessionId}/finish`, {
        method: 'POST',
        body: { completedItemIds: completedIds, note: note.trim() || undefined },
      });
      setStatus('COMPLETED');
      playSound('quest_finish');
      await onCompleted();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo finalizar el Time Quest');
    }
  }

  function handleCloseModal() {
    if (status === 'RUNNING') {
      void abortSession('FAILED', 'Se cerró la ventana del Time Quest antes de finalizar.');
    }
    onClose();
  }

  const allCompleted = quest ? quest.items.every((item) => completedIds.includes(item.id)) : false;
  const activeTimerItem = quest?.items.find((i) => i.id === activeTimerId) ?? null;
  const activeTimerTotal = activeTimerItem?.durationSeconds ?? 1;
  const progressPct = activeTimerItem
    ? Math.min(100, Math.round(((activeTimerTotal - secondsLeft) / activeTimerTotal) * 100))
    : 0;

  return (
    <Modal
      open={goal !== null}
      title={goal ? `Time Quest: ${goal.title}` : ''}
      onClose={handleCloseModal}
    >
      {goal && quest ? (
        <div>
          <p className="muted" style={{ marginTop: 0 }}>
            Recompensa: <strong>🪙 +{goal.rewardCoins} GoldyCoins</strong> ·{' '}
            {strictFocus
              ? graceSeconds === 0
                ? 'Modo foco estricto (salir de la ventana falla al instante).'
                : `Modo foco con margen de ${graceSeconds}s para volver a la ventana.`
              : 'Modo foco flexible.'}
          </p>

          {error ? <div className="alert error">{error}</div> : null}
          {failReason ? (
            <div className="alert error" role="alert">
              <strong>Intento fallido:</strong> {failReason}
            </div>
          ) : null}

          {graceLeft !== null ? (
            <div className="alert info" role="alert">
              ¡Vuelve a esta ventana! Tienes {graceLeft}s antes de que el Time Quest falle.
            </div>
          ) : null}

          {status === 'IDLE' ? (
            <div>
              <div className="quiz-box">
                <strong>Repertorio a completar:</strong>
                <ul style={{ marginBottom: 0 }}>
                  {quest.items.map((item) => (
                    <li key={item.id}>
                      {item.title}{' '}
                      <span className="badge">
                        {item.kind === 'TIMER' ? `Temporizador ${item.durationSeconds}s` : 'Checklist'}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <button type="button" className="primary" style={{ width: '100%' }} onClick={() => void handleStart()}>
                Iniciar Time Quest
              </button>
            </div>
          ) : null}

          {status === 'RUNNING' ? (
            <div>
              {activeTimerItem ? (
                <div className="quiz-box" style={{ borderColor: 'var(--gold)' }}>
                  <div className="between">
                    <strong>En curso: {activeTimerItem.title}</strong>
                    <span className="badge pending">Mantén esta ventana en foco</span>
                  </div>
                  <div className="timer-display">{formatSeconds(secondsLeft)}</div>
                  <div className="progress-bar">
                    <div style={{ width: `${progressPct}%` }} />
                  </div>
                </div>
              ) : null}

              {quest.items.map((item) => {
                const done = completedIds.includes(item.id);
                const isRunningThis = activeTimerId === item.id;
                return (
                  <div key={item.id} className="quiz-box between">
                    <div>
                      <strong>{item.title}</strong>{' '}
                      <span className="badge">
                        {item.kind === 'TIMER' ? `${item.durationSeconds}s` : 'Tarea'}
                      </span>
                    </div>
                    {done ? (
                      <span className="badge active">Completado</span>
                    ) : item.kind === 'CHECKLIST' ? (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setCompletedIds((prev) => [...prev, item.id])}
                      >
                        Marcar hecha
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="primary"
                        disabled={activeTimerId !== null}
                        onClick={() => {
                          setActiveTimerId(item.id);
                          setSecondsLeft(item.durationSeconds ?? 10);
                        }}
                      >
                        {isRunningThis ? 'Corriendo...' : 'Iniciar timer'}
                      </button>
                    )}
                  </div>
                );
              })}

              <div className="field">
                <label htmlFor="tq-note">Nota para revisión (opcional)</label>
                <input id="tq-note" value={note} onChange={(e) => setNote(e.target.value)} />
              </div>

              <div className="row" style={{ justifyContent: 'space-between' }}>
                <button
                  type="button"
                  className="danger"
                  onClick={() => void abortSession('STOPPED', 'Detenido manualmente por el usuario.')}
                >
                  Detener
                </button>
                <button
                  type="button"
                  className="success"
                  disabled={!allCompleted}
                  onClick={() => void handleFinish()}
                >
                  Finalizar y enviar a revisión
                </button>
              </div>
            </div>
          ) : null}

          {status === 'FAILED' || status === 'STOPPED' ? (
            <div className="row" style={{ justifyContent: 'space-between', marginTop: '0.75rem' }}>
              <span className="muted">
                Estado: <strong>{status}</strong>
              </span>
              <button type="button" className="primary" onClick={() => void handleStart()}>
                Reintentar Time Quest
              </button>
            </div>
          ) : null}

          {status === 'COMPLETED' ? (
            <div className="alert success">
              ¡Time Quest completado y enviado a revisión manual!
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
