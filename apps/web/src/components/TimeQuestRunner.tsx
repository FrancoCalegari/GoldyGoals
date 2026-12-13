import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../api';
import { playSound } from '../lib/sound';
import { showToast } from '../lib/toast';
import type { GoalItem, LiveCheckEntry, LiveTimeQuestSession, QuizAnswer } from '../types';
import { Modal } from './Modal';

interface TimeQuestRunnerProps {
  workspaceId: string;
  goal: GoalItem | null;
  liveTick?: number;
  onClose: () => void;
  onCompleted: (result: { status: string; coinsAwarded: number }) => Promise<void>;
}

function formatSeconds(total: number): string {
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function TimeQuestRunner({
  workspaceId,
  goal,
  liveTick = 0,
  onClose,
  onCompleted,
}: TimeQuestRunnerProps) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [status, setStatus] = useState<'IDLE' | 'RUNNING' | 'FAILED' | 'STOPPED' | 'COMPLETED'>('IDLE');
  const [completedIds, setCompletedIds] = useState<string[]>([]);
  const [activeTimerId, setActiveTimerId] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [graceLeft, setGraceLeft] = useState<number | null>(null);
  const [evidenceByItem, setEvidenceByItem] = useState<Record<string, string>>({});
  const [quizAnswersByItem, setQuizAnswersByItem] = useState<Record<string, Record<string, QuizAnswer>>>({});
  const [quizResultByItem, setQuizResultByItem] = useState<
    Record<string, { passed: boolean; percent: number; minPassPercent: number }>
  >({});
  const [liveCheckStatus, setLiveCheckStatus] = useState<Record<string, LiveCheckEntry>>({});
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failReason, setFailReason] = useState<string | null>(null);
  const [completionResult, setCompletionResult] = useState<{ status: string; coinsAwarded: number } | null>(null);

  const sessionRef = useRef<string | null>(null);
  const statusRef = useRef(status);
  const autoRequestedLiveRef = useRef<Set<string>>(new Set());
  statusRef.current = status;
  sessionRef.current = sessionId;

  const quest = goal?.questPayload ?? null;
  const sequential = quest?.sequential ?? true;
  const strictFocus = quest?.strictFocus ?? true;
  const graceSeconds = quest?.graceSeconds ?? 0;

  const syncProgress = useCallback(
    async (patch: {
      sessionIdOverride?: string;
      currentItemId?: string | null;
      currentPhaseIndex?: number;
      completedItemIds?: string[];
      activeTimerItemId?: string | null;
      activeTimerEndsAt?: string | null;
      requestLiveCheckItemId?: string;
    }) => {
      const sid = patch.sessionIdOverride ?? sessionRef.current;
      if (!goal || !sid || statusRef.current !== 'RUNNING') return;
      try {
        const res = await apiRequest<{
          liveState: { completedItemIds: string[]; liveCheckStatus: Record<string, LiveCheckEntry> };
        }>(`/workspaces/${workspaceId}/goals/${goal.id}/time-quest/${sid}/progress`, {
          method: 'POST',
          body: {
            currentItemId: patch.currentItemId,
            currentPhaseIndex: patch.currentPhaseIndex,
            completedItemIds: patch.completedItemIds,
            activeTimerItemId: patch.activeTimerItemId,
            activeTimerEndsAt: patch.activeTimerEndsAt,
            requestLiveCheckItemId: patch.requestLiveCheckItemId,
          },
        });
        setLiveCheckStatus(res.liveState.liveCheckStatus);
      } catch {
        // best-effort live sync
      }
    },
    [goal, workspaceId],
  );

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
    setEvidenceByItem({});
    setQuizAnswersByItem({});
    setQuizResultByItem({});
    setLiveCheckStatus({});
    autoRequestedLiveRef.current = new Set();
    setNote('');
    setError(null);
    setFailReason(null);
    setCompletionResult(null);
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
          setCompletedIds((ids) => {
            const nextIds = ids.includes(activeTimerId) ? ids : [...ids, activeTimerId];
            const items = quest?.items ?? [];
            const nextIdx = items.findIndex((it) => !nextIds.includes(it.id));
            void syncProgress({
              completedItemIds: nextIds,
              activeTimerItemId: null,
              activeTimerEndsAt: null,
              currentPhaseIndex: nextIdx >= 0 ? nextIdx : Math.max(0, items.length - 1),
              currentItemId: (nextIdx >= 0 ? items[nextIdx] : items[items.length - 1])?.id ?? null,
            });
            return nextIds;
          });
          setActiveTimerId(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [status, activeTimerId, quest, syncProgress]);

  const refreshLiveSession = useCallback(async () => {
    const sid = sessionRef.current;
    if (!sid || statusRef.current !== 'RUNNING') return;
    try {
      const list = await apiRequest<LiveTimeQuestSession[]>(
        `/workspaces/${workspaceId}/time-quest/live`,
      );
      const mine = list.find((s) => s.sessionId === sid);
      if (!mine) return;
      setLiveCheckStatus((prev) => {
        for (const [itemId, entry] of Object.entries(mine.liveState.liveCheckStatus)) {
          const prevStatus = prev[itemId]?.status;
          if (prevStatus !== entry.status) {
            if (entry.status === 'APPROVED') {
              playSound('coin_received');
              showToast('success', '¡Prueba en vivo aprobada! Ya puedes avanzar a la siguiente fase.');
            } else if (entry.status === 'REJECTED') {
              playSound('quest_fail');
              showToast(
                'error',
                entry.note || 'Tu evaluador no aprobó la fase aún. Repasa e intenta de nuevo.',
              );
            }
          }
        }
        return mine.liveState.liveCheckStatus;
      });
      setCompletedIds((prev) => {
        const merged = new Set(prev);
        for (const id of mine.liveState.completedItemIds) {
          merged.add(id);
        }
        return Array.from(merged);
      });
    } catch {
      // ignore transient poll error
    }
  }, [workspaceId]);

  // Refresh when SSE signals live update or while waiting on a LIVE_TEST phase
  useEffect(() => {
    if (status === 'RUNNING' && sessionId) {
      void refreshLiveSession();
    }
  }, [liveTick, status, sessionId, refreshLiveSession]);

  useEffect(() => {
    if (status !== 'RUNNING' || !quest) return;
    const hasPendingLive = quest.items.some((item, idx) => {
      if (item.kind !== 'LIVE_TEST') return false;
      const done = completedIds.includes(item.id);
      const unlocked = !sequential || idx === 0 || completedIds.includes(quest.items[idx - 1].id);
      return unlocked && !done;
    });
    if (!hasPendingLive) return;

    for (const [idx, item] of quest.items.entries()) {
      if (item.kind !== 'LIVE_TEST') continue;
      const done = completedIds.includes(item.id);
      const unlocked = !sequential || idx === 0 || completedIds.includes(quest.items[idx - 1].id);
      if (unlocked && !done && !autoRequestedLiveRef.current.has(item.id)) {
        autoRequestedLiveRef.current.add(item.id);
        void syncProgress({
          currentItemId: item.id,
          currentPhaseIndex: idx,
          requestLiveCheckItemId: item.id,
        });
      }
    }

    const poll = window.setInterval(() => void refreshLiveSession(), 4000);
    return () => window.clearInterval(poll);
  }, [status, quest, completedIds, sequential, syncProgress, refreshLiveSession]);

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
    setQuizResultByItem({});
    setLiveCheckStatus({});
    autoRequestedLiveRef.current = new Set();
    try {
      const res = await apiRequest<{ sessionId: string }>(
        `/workspaces/${workspaceId}/goals/${goal.id}/time-quest/start`,
        { method: 'POST', body: {} },
      );
      setSessionId(res.sessionId);
      setCompletedIds([]);
      setCompletionResult(null);
      setStatus('RUNNING');
      playSound('quest_start');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'No se pudo iniciar Time Quest';
      setError(msg);
      showToast('error', msg);
    }
  }

  function markPhaseCompleted(itemId: string) {
    setCompletedIds((prev) => {
      const nextIds = prev.includes(itemId) ? prev : [...prev, itemId];
      const items = quest?.items ?? [];
      const nextIdx = items.findIndex((it) => !nextIds.includes(it.id));
      void syncProgress({
        completedItemIds: nextIds,
        currentPhaseIndex: nextIdx >= 0 ? nextIdx : Math.max(0, items.length - 1),
        currentItemId: (nextIdx >= 0 ? items[nextIdx] : items[items.length - 1])?.id ?? null,
      });
      return nextIds;
    });
  }

  async function handleVerifyQuizPhase(itemId: string) {
    if (!goal || !sessionId) return;
    setError(null);
    const ansMap = quizAnswersByItem[itemId] ?? {};
    const answersPayload = Object.values(ansMap);
    try {
      const res = await apiRequest<{ passed: boolean; percent: number; minPassPercent: number }>(
        `/workspaces/${workspaceId}/goals/${goal.id}/time-quest/${sessionId}/check-quiz`,
        { method: 'POST', body: { itemId, answersPayload } },
      );
      setQuizResultByItem((prev) => ({ ...prev, [itemId]: res }));
      if (res.passed) {
        markPhaseCompleted(itemId);
        playSound('coin_received');
      } else {
        playSound('quest_fail');
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'No se pudo verificar el cuestionario';
      setError(msg);
      showToast('error', msg);
    }
  }

  async function handleFinish() {
    if (!goal || !sessionId || !quest) return;
    setError(null);
    try {
      const itemSubmissions = quest.items
        .filter((it) => it.kind === 'EVIDENCE' || it.kind === 'QUIZ')
        .map((it) =>
          it.kind === 'EVIDENCE'
            ? { itemId: it.id, evidenceText: evidenceByItem[it.id] ?? '' }
            : { itemId: it.id, answersPayload: Object.values(quizAnswersByItem[it.id] ?? {}) },
        );

      const res = await apiRequest<{ status: string; coinsAwarded?: number }>(
        `/workspaces/${workspaceId}/goals/${goal.id}/time-quest/${sessionId}/finish`,
        {
          method: 'POST',
          body: {
            completedItemIds: completedIds,
            itemSubmissions,
            note: note.trim() || undefined,
          },
        },
      );
      const result = { status: res.status, coinsAwarded: res.coinsAwarded ?? 0 };
      setCompletionResult(result);
      setStatus('COMPLETED');
      playSound('quest_finish');
      await onCompleted(result);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'No se pudo finalizar el Time Quest';
      setError(msg);
      showToast('error', msg);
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
            {sequential ? 'Fases secuenciales (se desbloquean en orden) · ' : ''}
            {strictFocus
              ? graceSeconds === 0
                ? 'Foco estricto (salir de la ventana falla al instante).'
                : `Foco con margen de ${graceSeconds}s para volver a la ventana.`
              : 'Foco flexible.'}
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
                <strong>Fases del repertorio:</strong>
                <ol style={{ marginBottom: 0 }}>
                  {quest.items.map((item) => (
                    <li key={item.id}>
                      {item.title}{' '}
                      <span className="badge">
                        {item.kind === 'TIMER'
                          ? `Temporizador ${item.durationSeconds}s`
                          : item.kind === 'QUIZ'
                            ? `Cuestionario (mín ${item.minPassPercent ?? 70}%)`
                            : item.kind === 'EVIDENCE'
                              ? 'Evidencia'
                              : item.kind === 'LIVE_TEST'
                                ? 'Prueba en vivo (evaluador)'
                                : 'Checklist'}
                      </span>
                    </li>
                  ))}
                </ol>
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

              {quest.items.map((item, idx) => {
                const done = completedIds.includes(item.id);
                const unlocked = !sequential || idx === 0 || completedIds.includes(quest.items[idx - 1].id);
                const isRunningThis = activeTimerId === item.id;
                const quizRes = quizResultByItem[item.id];

                return (
                  <div
                    key={item.id}
                    className="quiz-box"
                    style={{ opacity: unlocked ? 1 : 0.55 }}
                  >
                    <div className="between">
                      <div>
                        <strong>
                          Fase {idx + 1}: {item.title}
                        </strong>{' '}
                        <span className="badge">
                          {item.kind === 'TIMER'
                            ? `${item.durationSeconds}s`
                            : item.kind === 'QUIZ'
                              ? `Quiz · mín ${item.minPassPercent ?? 70}%`
                              : item.kind === 'EVIDENCE'
                                ? 'Evidencia'
                                : item.kind === 'LIVE_TEST'
                                  ? 'Prueba en vivo'
                                  : 'Tarea'}
                        </span>
                      </div>
                      {done ? (
                        <span className="badge active">Completado</span>
                      ) : !unlocked ? (
                        <span className="badge">🔒 Bloqueado</span>
                      ) : null}
                    </div>

                    {unlocked && !done && item.kind === 'CHECKLIST' ? (
                      <div style={{ marginTop: '0.6rem' }}>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => markPhaseCompleted(item.id)}
                        >
                          Marcar fase completada
                        </button>
                      </div>
                    ) : null}

                    {unlocked && !done && item.kind === 'TIMER' ? (
                      <div style={{ marginTop: '0.6rem' }}>
                        <button
                          type="button"
                          className="primary"
                          disabled={activeTimerId !== null}
                          onClick={() => {
                            const dur = item.durationSeconds ?? 10;
                            setActiveTimerId(item.id);
                            setSecondsLeft(dur);
                            void syncProgress({
                              currentItemId: item.id,
                              currentPhaseIndex: idx,
                              activeTimerItemId: item.id,
                              activeTimerEndsAt: new Date(Date.now() + dur * 1000).toISOString(),
                            });
                          }}
                        >
                          {isRunningThis ? 'Temporizador en curso...' : 'Iniciar temporizador'}
                        </button>
                      </div>
                    ) : null}

                    {unlocked && !done && item.kind === 'EVIDENCE' ? (
                      <div style={{ marginTop: '0.6rem' }}>
                        <div className="field" style={{ marginBottom: '0.5rem' }}>
                          <label htmlFor={`tq-ev-${item.id}`}>Evidencia / resumen</label>
                          <textarea
                            id={`tq-ev-${item.id}`}
                            value={evidenceByItem[item.id] ?? ''}
                            onChange={(e) =>
                              setEvidenceByItem((prev) => ({ ...prev, [item.id]: e.target.value }))
                            }
                          />
                        </div>
                        <button
                          type="button"
                          className="secondary"
                          disabled={!evidenceByItem[item.id]?.trim()}
                          onClick={() => markPhaseCompleted(item.id)}
                        >
                          Completar evidencia
                        </button>
                      </div>
                    ) : null}

                    {unlocked && !done && item.kind === 'LIVE_TEST' ? (
                      <div style={{ marginTop: '0.6rem' }}>
                        {liveCheckStatus[item.id]?.status === 'REJECTED' ? (
                          <div className="alert error" style={{ marginBottom: '0.5rem' }}>
                            <strong>Aún no aprobada</strong>
                            {liveCheckStatus[item.id]?.reviewedByName
                              ? ` por ${liveCheckStatus[item.id].reviewedByName}`
                              : ''}
                            {liveCheckStatus[item.id]?.note
                              ? `: ${liveCheckStatus[item.id].note}`
                              : '. Repasa y vuelve a explicarlo para continuar.'}
                          </div>
                        ) : (
                          <div className="alert info" style={{ marginBottom: '0.5rem' }}>
                            🎙️ <strong>Prueba en vivo:</strong> Explica lo aprendido a tu evaluador en la
                            sección <strong>En Vivo</strong>. Debes esperar su aprobación manual para avanzar.
                          </div>
                        )}
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            void syncProgress({
                              currentItemId: item.id,
                              currentPhaseIndex: idx,
                              requestLiveCheckItemId: item.id,
                            });
                            showToast('info', 'Se notificó al evaluador que estás listo para la prueba en vivo.');
                          }}
                        >
                          {liveCheckStatus[item.id]?.status === 'REJECTED'
                            ? 'Volver a solicitar evaluación en vivo'
                            : 'Notificar al evaluador'}
                        </button>
                      </div>
                    ) : null}

                    {unlocked && !done && item.kind === 'QUIZ' && item.quizPayload ? (
                      <div style={{ marginTop: '0.75rem' }}>
                        {quizRes && !quizRes.passed ? (
                          <div className="alert error">
                            Obtuviste <strong>{quizRes.percent}%</strong>. Necesitas al menos{' '}
                            <strong>{quizRes.minPassPercent}%</strong> para desbloquear la siguiente fase.
                            Revisa tus respuestas e intenta nuevamente.
                          </div>
                        ) : null}

                        {item.quizPayload.questions.map((q, qIdx) => {
                          const ans = quizAnswersByItem[item.id]?.[q.id] ?? { questionId: q.id };
                          const setAns = (next: QuizAnswer) =>
                            setQuizAnswersByItem((prev) => ({
                              ...prev,
                              [item.id]: { ...(prev[item.id] ?? {}), [q.id]: next },
                            }));

                          return (
                            <div
                              key={q.id}
                              className="quiz-box"
                              style={{ background: 'var(--md-surface-container-lowest)' }}
                            >
                              <p style={{ marginTop: 0, fontWeight: 700 }}>
                                {qIdx + 1}. {q.prompt} ({q.points} pts)
                              </p>
                              {q.kind === 'MULTIPLE_CHOICE' ? (
                                q.options.map((opt, optIdx) => (
                                  <label key={optIdx} className="inline-check">
                                    <input
                                      type="radio"
                                      name={`tq-q-${item.id}-${q.id}`}
                                      checked={ans.selectedOptionIndex === optIdx}
                                      onChange={() => setAns({ questionId: q.id, selectedOptionIndex: optIdx })}
                                    />
                                    {opt}
                                  </label>
                                ))
                              ) : null}
                              {q.kind === 'TRUE_FALSE' ? (
                                <>
                                  <label className="inline-check">
                                    <input
                                      type="radio"
                                      name={`tq-q-${item.id}-${q.id}`}
                                      checked={ans.selectedBoolean === true}
                                      onChange={() => setAns({ questionId: q.id, selectedBoolean: true })}
                                    />
                                    Verdadero
                                  </label>
                                  <label className="inline-check">
                                    <input
                                      type="radio"
                                      name={`tq-q-${item.id}-${q.id}`}
                                      checked={ans.selectedBoolean === false}
                                      onChange={() => setAns({ questionId: q.id, selectedBoolean: false })}
                                    />
                                    Falso
                                  </label>
                                </>
                              ) : null}
                              {q.kind === 'OPEN_TEXT' ? (
                                <textarea
                                  aria-label={q.prompt}
                                  value={ans.textAnswer ?? ''}
                                  onChange={(e) => setAns({ questionId: q.id, textAnswer: e.target.value })}
                                />
                              ) : null}
                            </div>
                          );
                        })}

                        <button
                          type="button"
                          className="primary"
                          onClick={() => void handleVerifyQuizPhase(item.id)}
                        >
                          Verificar cuestionario (mín {item.minPassPercent ?? 70}%)
                        </button>
                      </div>
                    ) : null}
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
                  Reclamar recompensa (+{goal.rewardCoins} 🪙)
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
              {completionResult?.status === 'APPROVED'
                ? `¡Time Quest completado y aprobado automáticamente! Se acreditaron +${completionResult.coinsAwarded} GoldyCoins.`
                : '¡Time Quest completado! Tu solicitud de recompensa fue enviada a revisión manual.'}
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
