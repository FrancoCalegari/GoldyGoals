import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, apiRequest } from '../api';
import { playSound } from '../lib/sound';
import { showToast } from '../lib/toast';
import type {
  GoalDifficulty,
  GoalItem,
  QuestPayload,
  QuizAnswer,
  SubmissionItem,
  TimeQuestItem,
  WorkspaceDetail,
} from '../types';

const DIFFICULTY_META: Record<GoalDifficulty, { label: string; icon: string }> = {
  COMMON: { label: 'Común', icon: '⚪' },
  MEDIUM: { label: 'Dificultad media', icon: '🟠' },
  HARD: { label: 'Dificultad difícil', icon: '🔴' },
};
import { Modal } from './Modal';
import {
  fromQuizPayload,
  makeEmptyQuestion,
  QuizQuestionsEditor,
  toQuizPayload,
  type DraftQuestion,
} from './QuizQuestionsEditor';
import { TimeQuestRunner } from './TimeQuestRunner';

interface GoalsPanelProps {
  workspace: WorkspaceDetail;
  refreshKey?: number;
  liveTick?: number;
  onOpenLive?: () => void;
  onWalletUpdated: () => Promise<void>;
}

type DraftQuestItem = {
  id: string;
  title: string;
  kind: TimeQuestItem['kind'];
  durationSeconds: number;
  minPassPercent: number;
  questions: DraftQuestion[];
};

function splitSeconds(totalSeconds: number): { hours: number; minutes: number; seconds: number } {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return { hours, minutes, seconds };
}

function formatTotalSeconds(totalSeconds: number): string {
  const { hours, minutes, seconds } = splitSeconds(totalSeconds);
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0 || hours > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(' ');
}

function makeEmptyQuestItem(idx: number): DraftQuestItem {
  return {
    id: `t${idx}`,
    title: '',
    kind: 'TIMER',
    durationSeconds: 300,
    minPassPercent: 70,
    questions: [makeEmptyQuestion(1)],
  };
}

export function GoalsPanel({
  workspace,
  refreshKey = 0,
  liveTick = 0,
  onOpenLive,
  onWalletUpdated,
}: GoalsPanelProps) {
  const [goals, setGoals] = useState<GoalItem[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionItem[]>([]);
  const [groupFilter, setGroupFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'ARCHIVED' | 'ALL'>('ACTIVE');
  const [difficultyFilter, setDifficultyFilter] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  // Create / Edit modal state
  const [showGoalModal, setShowGoalModal] = useState(false);
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<'TASK' | 'CHALLENGE' | 'QUIZ' | 'PARTICIPATION' | 'TIME_QUEST'>('TASK');
  const [difficulty, setDifficulty] = useState<GoalDifficulty>('COMMON');
  const [rewardCoins, setRewardCoins] = useState(25);
  const [groupId, setGroupId] = useState('');
  const [isRepeatable, setIsRepeatable] = useState(false);
  const [autoVerify, setAutoVerify] = useState(false);
  const [quizMinPassPercent, setQuizMinPassPercent] = useState(70);
  const [questions, setQuestions] = useState<DraftQuestion[]>([makeEmptyQuestion(1)]);
  const [sequential, setSequential] = useState(true);
  const [strictFocus, setStrictFocus] = useState(true);
  const [graceSeconds, setGraceSeconds] = useState(0);
  const [questItems, setQuestItems] = useState<DraftQuestItem[]>([makeEmptyQuestItem(1)]);

  // Delete confirmation modal
  const [confirmDeleteGoal, setConfirmDeleteGoal] = useState<GoalItem | null>(null);

  // Submit / Time Quest modals
  const [activeGoal, setActiveGoal] = useState<GoalItem | null>(null);
  const [activeTimeQuest, setActiveTimeQuest] = useState<GoalItem | null>(null);
  const [evidenceText, setEvidenceText] = useState('');
  const [quizAnswers, setQuizAnswers] = useState<Record<string, QuizAnswer>>({});

  // Review modal state
  const [reviewingSub, setReviewingSub] = useState<SubmissionItem | null>(null);
  const [finalScore, setFinalScore] = useState('');
  const [reviewNote, setReviewNote] = useState('');

  // Participation award modal state
  const [awardGoal, setAwardGoal] = useState<GoalItem | null>(null);
  const [awardMemberId, setAwardMemberId] = useState('');
  const [awardNote, setAwardNote] = useState('');

  const myMember = workspace.myMembership;
  const canCreate =
    workspace.type === 'COUPLE' || myMember?.role === 'INSTITUTION_ADMIN' || myMember?.role === 'TEACHER';

  const loadData = useCallback(async () => {
    try {
      const search = new URLSearchParams();
      if (groupFilter) search.set('groupId', groupFilter);
      if (statusFilter !== 'ALL') search.set('status', statusFilter);
      if (difficultyFilter) search.set('difficulty', difficultyFilter);
      const qs = search.toString() ? `?${search.toString()}` : '';
      const [gList, sList] = await Promise.all([
        apiRequest<GoalItem[]>(`/workspaces/${workspace.id}/goals${qs}`),
        apiRequest<SubmissionItem[]>(`/workspaces/${workspace.id}/submissions`),
      ]);
      setGoals(gList);
      setSubmissions(sList);
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Error cargando metas');
    }
  }, [workspace.id, groupFilter, statusFilter, difficultyFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshKey]);

  function openCreateModal() {
    setError(null);
    setEditingGoalId(null);
    setTitle('');
    setDescription('');
    setType('TASK');
    setDifficulty('COMMON');
    setRewardCoins(25);
    setGroupId('');
    setIsRepeatable(false);
    setAutoVerify(false);
    setQuizMinPassPercent(70);
    setQuestions([makeEmptyQuestion(1)]);
    setSequential(true);
    setStrictFocus(true);
    setGraceSeconds(0);
    setQuestItems([makeEmptyQuestItem(1)]);
    setShowGoalModal(true);
  }

  function openEditModal(g: GoalItem) {
    setError(null);
    setEditingGoalId(g.id);
    setTitle(g.title);
    setDescription(g.description);
    setType(g.type);
    setDifficulty(g.difficulty ?? 'COMMON');
    setRewardCoins(g.rewardCoins);
    setGroupId(g.groupId ?? '');
    setIsRepeatable(g.isRepeatable);
    setAutoVerify(Boolean(g.autoVerify));
    setQuizMinPassPercent(g.quizPayload?.minPassPercent ?? 70);
    setQuestions(fromQuizPayload(g.quizPayload));
    if (g.questPayload) {
      setSequential(g.questPayload.sequential ?? true);
      setStrictFocus(g.questPayload.strictFocus);
      setGraceSeconds(g.questPayload.graceSeconds);
      setQuestItems(
        g.questPayload.items.map((it) => ({
          id: it.id,
          title: it.title,
          kind: it.kind,
          durationSeconds: it.durationSeconds ?? 300,
          minPassPercent: it.minPassPercent ?? 70,
          questions: fromQuizPayload(it.quizPayload),
        })),
      );
    } else {
      setSequential(true);
      setStrictFocus(true);
      setGraceSeconds(0);
      setQuestItems([makeEmptyQuestItem(1)]);
    }
    setShowGoalModal(true);
  }

  async function handleSaveGoal(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const effectiveAutoVerify = type === 'PARTICIPATION' ? false : autoVerify;
      const quizPayload =
        type === 'QUIZ'
          ? {
              ...toQuizPayload(questions),
              minPassPercent: effectiveAutoVerify ? quizMinPassPercent : undefined,
            }
          : undefined;

      let questPayload: QuestPayload | undefined;
      if (type === 'TIME_QUEST') {
        questPayload = {
          sequential,
          strictFocus,
          graceSeconds,
          items: questItems.map((it) => ({
            id: it.id,
            title: it.title,
            kind: it.kind,
            durationSeconds: it.kind === 'TIMER' ? Math.min(14_400, Math.max(5, Number(it.durationSeconds || 5))) : null,
            minPassPercent: it.kind === 'QUIZ' ? Number(it.minPassPercent ?? 70) : null,
            quizPayload: it.kind === 'QUIZ' ? toQuizPayload(it.questions) : null,
          })),
        };
      }

      if (editingGoalId) {
        await apiRequest(`/workspaces/${workspace.id}/goals/${editingGoalId}`, {
          method: 'PATCH',
          body: {
            title,
            description,
            difficulty,
            rewardCoins,
            groupId: workspace.type === 'INSTITUTION' ? groupId || null : undefined,
            isRepeatable,
            autoVerify: effectiveAutoVerify,
            quizPayload,
            questPayload,
          },
        });
        showToast('success', 'Objetivo actualizado.');
      } else {
        await apiRequest(`/workspaces/${workspace.id}/goals`, {
          method: 'POST',
          body: {
            title,
            description,
            type,
            difficulty,
            rewardCoins,
            groupId: groupId || null,
            isRepeatable,
            autoVerify: effectiveAutoVerify,
            quizPayload,
            questPayload,
          },
        });
        showToast('success', 'Objetivo creado correctamente.');
      }

      setShowGoalModal(false);
      setEditingGoalId(null);
      await loadData();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'No se pudo guardar el objetivo';
      setError(msg);
      showToast('error', msg);
    }
  }

  async function handleToggleGoalStatus(g: GoalItem) {
    const nextStatus = g.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE';
    try {
      await apiRequest(`/workspaces/${workspace.id}/goals/${g.id}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      showToast('success', nextStatus === 'ARCHIVED' ? 'Meta archivada.' : 'Meta reactivada.');
      await loadData();
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'No se pudo cambiar el estado');
    }
  }

  async function handleDeleteGoal() {
    if (!confirmDeleteGoal) return;
    try {
      await apiRequest(`/workspaces/${workspace.id}/goals/${confirmDeleteGoal.id}`, {
        method: 'DELETE',
      });
      setConfirmDeleteGoal(null);
      showToast('success', 'Meta eliminada.');
      await loadData();
    } catch (err) {
      setConfirmDeleteGoal(null);
      showToast('error', err instanceof ApiError ? err.message : 'No se pudo eliminar la meta');
    }
  }

  function openSubmitModal(goal: GoalItem) {
    setError(null);
    setActiveGoal(goal);
    setEvidenceText('');
    const init: Record<string, QuizAnswer> = {};
    if (goal.quizPayload) {
      for (const q of goal.quizPayload.questions) {
        init[q.id] = { questionId: q.id };
      }
    }
    setQuizAnswers(init);
  }

  async function handleSubmitGoal(e: FormEvent) {
    e.preventDefault();
    if (!activeGoal) return;
    setError(null);
    try {
      const body =
        activeGoal.type === 'QUIZ'
          ? { answersPayload: Object.values(quizAnswers) }
          : { evidenceText };

      const res = await apiRequest<{ status: string; coinsAwarded: number; reviewNote?: string | null }>(
        `/workspaces/${workspace.id}/goals/${activeGoal.id}/submit`,
        {
          method: 'POST',
          body,
        },
      );

      setActiveGoal(null);
      if (res.status === 'APPROVED') {
        playSound('coin_received');
        showToast('success', `¡Meta aprobada automáticamente! +${res.coinsAwarded} GoldyCoins acreditadas.`);
        await onWalletUpdated();
      } else if (res.status === 'REJECTED') {
        playSound('quest_fail');
        showToast('error', res.reviewNote || 'No alcanzaste el porcentaje mínimo para aprobar.');
      } else {
        showToast('info', 'Entrega enviada a revisión manual.');
      }
      await loadData();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Error al enviar entrega';
      setError(msg);
      showToast('error', msg);
    }
  }

  async function handleReviewDecision(decision: 'APPROVED' | 'REJECTED') {
    if (!reviewingSub) return;
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspace.id}/submissions/${reviewingSub.id}/review`, {
        method: 'POST',
        body: {
          decision,
          finalScore: finalScore.trim() ? Number(finalScore) : undefined,
          reviewNote: reviewNote.trim() || undefined,
        },
      });
      setReviewingSub(null);
      showToast(
        decision === 'APPROVED' ? 'success' : 'info',
        decision === 'APPROVED' ? 'Entrega aprobada y GoldyCoins acreditadas.' : 'Entrega rechazada.',
      );
      await loadData();
      await onWalletUpdated();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Error al revisar entrega';
      setError(msg);
      showToast('error', msg);
    }
  }

  async function handleAwardParticipation(e: FormEvent) {
    e.preventDefault();
    if (!awardGoal || !awardMemberId) return;
    setError(null);
    try {
      await apiRequest(`/workspaces/${workspace.id}/goals/${awardGoal.id}/award`, {
        method: 'POST',
        body: {
          memberIds: [awardMemberId],
          note: awardNote.trim() || undefined,
        },
      });
      setAwardGoal(null);
      setAwardMemberId('');
      setAwardNote('');
      showToast('success', 'GoldyCoins otorgadas por participación.');
      await loadData();
      await onWalletUpdated();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Error al otorgar GoldyCoins';
      setError(msg);
      showToast('error', msg);
    }
  }

  const awardTargets = workspace.members.filter((m) => {
    if (m.status !== 'ACTIVE' || m.id === myMember?.id) return false;
    if (workspace.type === 'INSTITUTION') return m.role === 'STUDENT';
    return true;
  });

  const pendingToReview = submissions.filter((s) => s.status === 'PENDING_REVIEW' && s.canReview);

  return (
    <section>
      <div className="between" style={{ marginBottom: '1rem' }}>
        <div>
          <h2 style={{ margin: 0 }}>Metas, Retos y Cuestionarios</h2>
          <p className="muted" style={{ margin: 0 }}>
            {workspace.type === 'COUPLE'
              ? 'Ambos pueden crear metas para el otro. Quien crea la meta revisa y acredita las GoldyCoins.'
              : 'Objetivos por curso, taller o generales. Todas las entregas pasan a revisión manual.'}
          </p>
        </div>

        <div className="row">
          <select
            aria-label="Filtrar metas por dificultad"
            value={difficultyFilter}
            onChange={(e) => setDifficultyFilter(e.target.value)}
            style={{ width: 'auto', minWidth: '165px' }}
          >
            <option value="">Todas las dificultades</option>
            <option value="COMMON">⚪ Común</option>
            <option value="MEDIUM">🟠 Dificultad media</option>
            <option value="HARD">🔴 Dificultad difícil</option>
          </select>

          <select
            aria-label="Filtrar metas por estado"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'ACTIVE' | 'ARCHIVED' | 'ALL')}
            style={{ width: 'auto', minWidth: '140px' }}
          >
            <option value="ACTIVE">Activas</option>
            <option value="ARCHIVED">Archivadas</option>
            <option value="ALL">Todas</option>
          </select>

          {workspace.type === 'INSTITUTION' && workspace.groups.length > 0 ? (
            <select
              aria-label="Filtrar por curso o taller"
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
              style={{ width: 'auto', minWidth: '190px' }}
            >
              <option value="">Todos los cursos/talleres</option>
              {workspace.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          ) : null}

          {onOpenLive ? (
            <button type="button" className="secondary" onClick={onOpenLive}>
              📡 Modo en vivo
            </button>
          ) : null}

          {canCreate ? (
            <button type="button" className="primary" onClick={openCreateModal}>
              + Nueva meta / quiz
            </button>
          ) : null}
        </div>
      </div>

      {pendingToReview.length > 0 ? (
        <div className="card" style={{ marginBottom: '1.25rem', borderColor: '#f59e0b' }}>
          <h3 style={{ marginBottom: '0.6rem' }}>
            Entregas pendientes por revisar ({pendingToReview.length})
          </h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Meta</th>
                  <th>Participante</th>
                  <th>Tipo</th>
                  <th>Puntaje sugerido</th>
                  <th>Acción</th>
                </tr>
              </thead>
              <tbody>
                {pendingToReview.map((sub) => (
                  <tr key={sub.id}>
                    <td>{sub.goalTitle}</td>
                    <td>{sub.submitterName}</td>
                    <td>
                      <span className="badge">{sub.goalType}</span>
                    </td>
                    <td>{sub.suggestedScore !== null ? `${sub.suggestedScore} pts` : '—'}</td>
                    <td>
                      <button
                        type="button"
                        className="primary"
                        onClick={() => {
                          setReviewingSub(sub);
                          setFinalScore(sub.suggestedScore !== null ? String(sub.suggestedScore) : '');
                          setReviewNote('');
                        }}
                      >
                        Revisar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="grid">
        {goals.map((g) => {
          const isCreator = g.createdByMemberId === myMember?.id;
          const canManageGoal =
            (workspace.type === 'COUPLE' && isCreator) ||
            (workspace.type === 'INSTITUTION' &&
              (myMember?.role === 'INSTITUTION_ADMIN' || myMember?.role === 'TEACHER'));
          const canSubmit =
            g.status === 'ACTIVE' &&
            g.type !== 'PARTICIPATION' &&
            ((workspace.type === 'COUPLE' && !isCreator) ||
              (workspace.type === 'INSTITUTION' && myMember?.role === 'STUDENT'));
          const canAward = g.status === 'ACTIVE' && canManageGoal;

          const diff = g.difficulty ?? 'COMMON';
          const diffMeta = DIFFICULTY_META[diff];

          return (
            <article
              key={g.id}
              className={`card goal-card difficulty-${diff}`}
              style={{ opacity: g.status === 'ARCHIVED' ? 0.72 : 1 }}
            >
              <div className="card-header">
                <div>
                  <div className="row" style={{ gap: '0.35rem', marginBottom: '0.35rem' }}>
                    <span className={`badge difficulty-badge-${diff}`}>
                      <span aria-hidden="true">{diffMeta.icon}</span> {diffMeta.label}
                    </span>
                    <span className="badge info">{g.type}</span>
                    {g.autoVerify ? <span className="badge approved">⚡ Auto-verificación</span> : null}
                    {g.questPayload?.items.some((it) => it.kind === 'LIVE_TEST') ? (
                      <span className="badge pending">🎙️ Prueba en vivo</span>
                    ) : null}
                    {g.status === 'ARCHIVED' ? <span className="badge rejected">Archivada</span> : null}
                    {g.groupName ? <span className="badge">{g.groupName}</span> : null}
                  </div>
                  <h3 className="goal-title">{g.title}</h3>
                </div>
                <span className="coin-pill">🪙 +{g.rewardCoins}</span>
              </div>

              <p className="muted" style={{ marginTop: '0.25rem' }}>
                {g.description || 'Sin descripción adicional.'}
              </p>
              <p className="goal-meta">
                Creado por: <strong>{g.creatorName}</strong>
                {g.quizPayload ? ` · ${g.quizPayload.questions.length} preguntas` : ''}
                {g.questPayload
                  ? ` · ${g.questPayload.items.length} pasos · ${g.questPayload.strictFocus ? `Foco estricto (margen ${g.questPayload.graceSeconds}s)` : 'Foco flexible'}`
                  : ''}
                {g.isRepeatable ? ' · Repetible' : ''}
              </p>

              <div className="row" style={{ marginTop: '0.75rem' }}>
                {canSubmit && g.type === 'TIME_QUEST' ? (
                  <button type="button" className="primary" onClick={() => setActiveTimeQuest(g)}>
                    ⏱️ Iniciar Time Quest
                  </button>
                ) : null}

                {canSubmit && g.type !== 'TIME_QUEST' ? (
                  <button type="button" className="primary" onClick={() => openSubmitModal(g)}>
                    {g.type === 'QUIZ' ? 'Responder cuestionario' : 'Enviar evidencia'}
                  </button>
                ) : null}

                {canAward && g.type === 'PARTICIPATION' ? (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setAwardGoal(g);
                      setAwardMemberId(awardTargets[0]?.id ?? '');
                      setAwardNote('');
                    }}
                  >
                    Otorgar participación
                  </button>
                ) : null}

                {canManageGoal ? (
                  <>
                    <button type="button" className="secondary" onClick={() => openEditModal(g)}>
                      Editar
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => void handleToggleGoalStatus(g)}
                    >
                      {g.status === 'ACTIVE' ? 'Archivar' : 'Reactivar'}
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => setConfirmDeleteGoal(g)}
                    >
                      Eliminar
                    </button>
                  </>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>

      {goals.length === 0 ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            Aún no hay metas creadas en este espacio.
          </p>
        </div>
      ) : null}

      <div className="card" style={{ marginTop: '1.25rem' }}>
        <h3 style={{ marginBottom: '0.75rem' }}>Historial de entregas ({submissions.length})</h3>
        {submissions.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            Sin entregas registradas todavía.
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Meta</th>
                  <th>Participante</th>
                  <th>Estado</th>
                  <th>GoldyCoins</th>
                  <th>Nota</th>
                </tr>
              </thead>
              <tbody>
                {submissions.map((s) => (
                  <tr key={s.id}>
                    <td>{s.goalTitle}</td>
                    <td>{s.submitterName}</td>
                    <td>
                      <span
                        className={`badge ${
                          s.status === 'APPROVED'
                            ? 'active'
                            : s.status === 'REJECTED'
                              ? 'rejected'
                              : 'pending'
                        }`}
                      >
                        {s.status}
                      </span>
                    </td>
                    <td>{s.coinsAwarded > 0 ? `+${s.coinsAwarded}` : '0'}</td>
                    <td>{s.reviewNote ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={showGoalModal}
        title={editingGoalId ? 'Editar meta' : 'Crear meta o cuestionario'}
        onClose={() => {
          setShowGoalModal(false);
          setEditingGoalId(null);
        }}
      >
        <form onSubmit={handleSaveGoal}>
          <div className="field">
            <label htmlFor="goal-type">Tipo</label>
            <select
              id="goal-type"
              disabled={editingGoalId !== null}
              value={type}
              onChange={(e) => setType(e.target.value as typeof type)}
            >
              <option value="TASK">Tarea / Meta (TASK)</option>
              <option value="CHALLENGE">Reto (CHALLENGE)</option>
              <option value="QUIZ">Cuestionario / Prueba (QUIZ)</option>
              <option value="TIME_QUEST">Time Quest con Temporizador (TIME_QUEST)</option>
              <option value="PARTICIPATION">Participación / Evento (PARTICIPATION)</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor="goal-difficulty">Dificultad de la meta</label>
            <select
              id="goal-difficulty"
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value as GoalDifficulty)}
            >
              <option value="COMMON">⚪ Común (Gris)</option>
              <option value="MEDIUM">🟠 Dificultad media (Naranja)</option>
              <option value="HARD">🔴 Dificultad difícil (Rojo)</option>
            </select>
          </div>

          {workspace.type === 'INSTITUTION' ? (
            <div className="field">
              <label htmlFor="goal-group">Curso / Taller (opcional)</label>
              <select id="goal-group" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                <option value="">General de toda la institución</option>
                {workspace.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.kind})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="goal-title">Título</label>
            <input
              id="goal-title"
              required
              minLength={2}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="goal-desc">Descripción / Consigna</label>
            <textarea
              id="goal-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="goal-coins">Recompensa en GoldyCoins</label>
            <input
              id="goal-coins"
              type="number"
              min={1}
              required
              value={rewardCoins}
              onChange={(e) => setRewardCoins(Number(e.target.value))}
            />
          </div>

          <label className="inline-check" style={{ marginBottom: '0.6rem' }}>
            <input
              type="checkbox"
              checked={isRepeatable}
              onChange={(e) => setIsRepeatable(e.target.checked)}
            />
            Permitir completar múltiples veces
          </label>

          {type !== 'PARTICIPATION' ? (
            <label className="inline-check" style={{ marginBottom: '0.75rem' }}>
              <input
                type="checkbox"
                checked={autoVerify}
                onChange={(e) => setAutoVerify(e.target.checked)}
              />
              Corroboración automática (acredita GoldyCoins al completar y aprobar sin revisión)
            </label>
          ) : null}

          {type === 'QUIZ' && autoVerify ? (
            <div className="field">
              <label htmlFor="goal-quiz-pass">Porcentaje mínimo para aprobar (%)</label>
              <input
                id="goal-quiz-pass"
                type="number"
                min={0}
                max={100}
                value={quizMinPassPercent}
                onChange={(e) => setQuizMinPassPercent(Number(e.target.value))}
              />
            </div>
          ) : null}

          {error ? <div className="alert error">{error}</div> : null}

          {type === 'TIME_QUEST' ? (
            <div>
              <div className="quiz-box">
                <label className="inline-check">
                  <input
                    type="checkbox"
                    checked={sequential}
                    onChange={(e) => setSequential(e.target.checked)}
                  />
                  Desbloquear fases secuencialmente (una tras otra)
                </label>
                <label className="inline-check">
                  <input
                    type="checkbox"
                    checked={strictFocus}
                    onChange={(e) => setStrictFocus(e.target.checked)}
                  />
                  Exigir ventana siempre en foco durante el temporizador
                </label>
                {strictFocus ? (
                  <div className="field" style={{ marginTop: '0.5rem', marginBottom: 0 }}>
                    <label htmlFor="tq-grace">Margen de tolerancia al perder foco (segundos, 0 = estricto)</label>
                    <input
                      id="tq-grace"
                      type="number"
                      min={0}
                      max={60}
                      value={graceSeconds}
                      onChange={(e) => setGraceSeconds(Number(e.target.value))}
                    />
                  </div>
                ) : null}
              </div>

              <div className="between" style={{ marginBottom: '0.5rem' }}>
                <strong>Fases del Time Quest</strong>
                <button
                  type="button"
                  className="secondary"
                  onClick={() =>
                    setQuestItems((prev) => [...prev, makeEmptyQuestItem(prev.length + 1)])
                  }
                >
                  + Agregar fase
                </button>
              </div>

              {questItems.map((it, idx) => (
                <div key={it.id} className="quiz-box">
                  <div className="between" style={{ marginBottom: '0.4rem' }}>
                    <strong>Fase #{idx + 1}</strong>
                    {questItems.length > 1 ? (
                      <button
                        type="button"
                        className="danger"
                        style={{ minHeight: '32px', padding: '0.2rem 0.55rem' }}
                        onClick={() => setQuestItems((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        Quitar
                      </button>
                    ) : null}
                  </div>
                  <div className="field">
                    <label htmlFor={`tq-kind-${idx}`}>Tipo de fase</label>
                    <select
                      id={`tq-kind-${idx}`}
                      value={it.kind}
                      onChange={(e) => {
                        const kind = e.target.value as TimeQuestItem['kind'];
                        setQuestItems((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, kind } : row)),
                        );
                      }}
                    >
                      <option value="TIMER">Temporizador en foco (TIMER)</option>
                      <option value="LIVE_TEST">Prueba en vivo con evaluador (LIVE_TEST)</option>
                      <option value="QUIZ">Cuestionario con % mínimo (QUIZ)</option>
                      <option value="EVIDENCE">Tarea con evidencia (EVIDENCE)</option>
                      <option value="CHECKLIST">Checklist simple (CHECKLIST)</option>
                    </select>
                  </div>
                  {it.kind === 'LIVE_TEST' ? (
                    <p className="muted" style={{ fontSize: '0.84rem', marginTop: 0 }}>
                      🎙️ En esta fase, el participante debe esperar en la sección en vivo a que el creador
                      apruebe manualmente su explicación para desbloquear la siguiente fase.
                    </p>
                  ) : null}
                  <div className="field">
                    <label htmlFor={`tq-title-${idx}`}>Nombre de la fase</label>
                    <input
                      id={`tq-title-${idx}`}
                      required
                      value={it.title}
                      onChange={(e) =>
                        setQuestItems((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, title: e.target.value } : row)),
                        )
                      }
                    />
                  </div>
                  {it.kind === 'TIMER' ? (
                    <fieldset
                      style={{
                        border: '1px solid var(--md-outline-variant)',
                        borderRadius: '14px',
                        padding: '0.75rem',
                        margin: 0,
                      }}
                    >
                      <legend style={{ fontWeight: 700, fontSize: '0.88rem', padding: '0 0.35rem' }}>
                        Duración del temporizador ({formatTotalSeconds(it.durationSeconds)})
                      </legend>
                      {(() => {
                        const { hours, minutes, seconds } = splitSeconds(it.durationSeconds);
                        const setHms = (h: number, m: number, s: number) => {
                          const clampedH = Math.min(4, Math.max(0, h));
                          const clampedM = Math.min(59, Math.max(0, m));
                          const clampedS = Math.min(59, Math.max(0, s));
                          const total = Math.min(14_400, clampedH * 3600 + clampedM * 60 + clampedS);
                          setQuestItems((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, durationSeconds: total } : row)),
                          );
                        };

                        return (
                          <div className="row">
                            <div className="field" style={{ flex: '1 1 85px', marginBottom: 0 }}>
                              <label htmlFor={`tq-h-${idx}`}>Horas</label>
                              <input
                                id={`tq-h-${idx}`}
                                type="number"
                                min={0}
                                max={4}
                                value={hours}
                                onChange={(e) => setHms(Number(e.target.value) || 0, minutes, seconds)}
                              />
                            </div>
                            <div className="field" style={{ flex: '1 1 85px', marginBottom: 0 }}>
                              <label htmlFor={`tq-m-${idx}`}>Minutos</label>
                              <input
                                id={`tq-m-${idx}`}
                                type="number"
                                min={0}
                                max={59}
                                value={minutes}
                                onChange={(e) => setHms(hours, Number(e.target.value) || 0, seconds)}
                              />
                            </div>
                            <div className="field" style={{ flex: '1 1 85px', marginBottom: 0 }}>
                              <label htmlFor={`tq-s-${idx}`}>Segundos</label>
                              <input
                                id={`tq-s-${idx}`}
                                type="number"
                                min={0}
                                max={59}
                                value={seconds}
                                onChange={(e) => setHms(hours, minutes, Number(e.target.value) || 0)}
                              />
                            </div>
                          </div>
                        );
                      })()}
                      {it.durationSeconds < 5 ? (
                        <p className="muted" style={{ color: 'var(--md-error)', margin: '0.4rem 0 0', fontSize: '0.82rem' }}>
                          Mínimo 5 segundos en total (se ajustará a 5s si es menor).
                        </p>
                      ) : null}
                    </fieldset>
                  ) : null}
                  {it.kind === 'QUIZ' ? (
                    <div style={{ marginTop: '0.5rem' }}>
                      <div className="field">
                        <label htmlFor={`tq-pass-${idx}`}>Porcentaje mínimo de éxito (%)</label>
                        <input
                          id={`tq-pass-${idx}`}
                          type="number"
                          min={0}
                          max={100}
                          required
                          value={it.minPassPercent}
                          onChange={(e) =>
                            setQuestItems((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, minPassPercent: Number(e.target.value) } : row,
                              ),
                            )
                          }
                        />
                      </div>
                      <QuizQuestionsEditor
                        idPrefix={`tq-${idx}`}
                        questions={it.questions}
                        onChange={(nextQuestions) =>
                          setQuestItems((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, questions: nextQuestions } : row,
                            ),
                          )
                        }
                      />
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          {type === 'QUIZ' ? (
            <QuizQuestionsEditor
              idPrefix="goal-quiz"
              questions={questions}
              onChange={setQuestions}
            />
          ) : null}

          <button type="submit" className="primary" style={{ width: '100%' }}>
            Guardar objetivo
          </button>
        </form>
      </Modal>

      <Modal
        open={activeGoal !== null}
        title={activeGoal ? `Completar: ${activeGoal.title}` : ''}
        onClose={() => setActiveGoal(null)}
      >
        {activeGoal ? (
          <form onSubmit={handleSubmitGoal}>
            {error ? <div className="alert error">{error}</div> : null}
            {activeGoal.type === 'QUIZ' && activeGoal.quizPayload ? (
              activeGoal.quizPayload.questions.map((q, idx) => {
                const ans = quizAnswers[q.id] ?? { questionId: q.id };
                return (
                  <div key={q.id} className="quiz-box">
                    <p style={{ marginTop: 0, fontWeight: 700 }}>
                      {idx + 1}. {q.prompt} ({q.points} pts)
                    </p>
                    {q.kind === 'MULTIPLE_CHOICE' ? (
                      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                        <legend className="muted" style={{ fontSize: '0.85rem' }}>
                          Elige una opción
                        </legend>
                        {q.options.map((opt, optIdx) => (
                          <label key={optIdx} className="inline-check">
                            <input
                              type="radio"
                              name={`ans-${q.id}`}
                              checked={ans.selectedOptionIndex === optIdx}
                              onChange={() =>
                                setQuizAnswers((prev) => ({
                                  ...prev,
                                  [q.id]: { questionId: q.id, selectedOptionIndex: optIdx },
                                }))
                              }
                            />
                            {opt}
                          </label>
                        ))}
                      </fieldset>
                    ) : null}

                    {q.kind === 'TRUE_FALSE' ? (
                      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                        <legend className="muted" style={{ fontSize: '0.85rem' }}>
                          Selecciona Verdadero o Falso
                        </legend>
                        <label className="inline-check">
                          <input
                            type="radio"
                            name={`ans-${q.id}`}
                            checked={ans.selectedBoolean === true}
                            onChange={() =>
                              setQuizAnswers((prev) => ({
                                ...prev,
                                [q.id]: { questionId: q.id, selectedBoolean: true },
                              }))
                            }
                          />
                          Verdadero
                        </label>
                        <label className="inline-check">
                          <input
                            type="radio"
                            name={`ans-${q.id}`}
                            checked={ans.selectedBoolean === false}
                            onChange={() =>
                              setQuizAnswers((prev) => ({
                                ...prev,
                                [q.id]: { questionId: q.id, selectedBoolean: false },
                              }))
                            }
                          />
                          Falso
                        </label>
                      </fieldset>
                    ) : null}

                    {q.kind === 'OPEN_TEXT' ? (
                      <div className="field" style={{ marginBottom: 0 }}>
                        <label htmlFor={`open-ans-${q.id}`}>Tu respuesta</label>
                        <textarea
                          id={`open-ans-${q.id}`}
                          required
                          value={ans.textAnswer ?? ''}
                          onChange={(e) =>
                            setQuizAnswers((prev) => ({
                              ...prev,
                              [q.id]: { questionId: q.id, textAnswer: e.target.value },
                            }))
                          }
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })
            ) : (
              <div className="field">
                <label htmlFor="evidence-text">Evidencia o comentario de cumplimiento</label>
                <textarea
                  id="evidence-text"
                  required
                  value={evidenceText}
                  onChange={(e) => setEvidenceText(e.target.value)}
                />
              </div>
            )}

            <button type="submit" className="primary" style={{ width: '100%' }}>
              Enviar a revisión manual
            </button>
          </form>
        ) : null}
      </Modal>

      <Modal
        open={reviewingSub !== null}
        title={reviewingSub ? `Revisar entrega: ${reviewingSub.goalTitle}` : ''}
        onClose={() => setReviewingSub(null)}
      >
        {reviewingSub ? (
          <div>
            <p>
              Participante: <strong>{reviewingSub.submitterName}</strong> · Premio:{' '}
              <strong>🪙 {reviewingSub.rewardCoins}</strong>
            </p>

            {reviewingSub.evidenceText ? (
              <div className="quiz-box">
                <strong>Evidencia enviada:</strong>
                <p style={{ marginBottom: 0 }}>{reviewingSub.evidenceText}</p>
              </div>
            ) : null}

            {reviewingSub.quizReview ? (
              <div>
                <p className="muted">
                  Puntaje sugerido: <strong>{reviewingSub.suggestedScore ?? 0}</strong> /{' '}
                  {reviewingSub.quizReview.evaluation?.maxScore ?? 0}
                </p>
                {reviewingSub.quizReview.quizPayload.questions.map((q, idx) => {
                  const ans = reviewingSub.answersPayload?.find((a) => a.questionId === q.id);
                  return (
                    <div key={q.id} className="quiz-box">
                      <strong>
                        {idx + 1}. {q.prompt}
                      </strong>
                      <p style={{ margin: '0.3rem 0' }}>
                        Respuesta enviada:{' '}
                        <code>
                          {q.kind === 'MULTIPLE_CHOICE'
                            ? ans?.selectedOptionIndex !== undefined
                              ? q.options[ans.selectedOptionIndex] ?? '—'
                              : '—'
                            : q.kind === 'TRUE_FALSE'
                              ? ans?.selectedBoolean === undefined
                                ? '—'
                                : ans.selectedBoolean
                                  ? 'Verdadero'
                                  : 'Falso'
                              : ans?.textAnswer ?? '—'}
                        </code>
                      </p>
                      <p className="muted" style={{ margin: 0 }}>
                        Respuesta correcta configurada:{' '}
                        <strong>
                          {q.kind === 'MULTIPLE_CHOICE'
                            ? q.options[q.correctOptionIndex ?? 0]
                            : q.kind === 'TRUE_FALSE'
                              ? q.correctBoolean
                                ? 'Verdadero'
                                : 'Falso'
                              : q.expectedAnswer ?? '(Evaluación manual)'}
                        </strong>
                      </p>
                    </div>
                  );
                })}
              </div>
            ) : null}

            <div className="field">
              <label htmlFor="rev-score">Puntaje final (opcional)</label>
              <input
                id="rev-score"
                type="number"
                value={finalScore}
                onChange={(e) => setFinalScore(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="rev-note">Nota de revisión (opcional)</label>
              <input
                id="rev-note"
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
              />
            </div>

            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="danger"
                onClick={() => void handleReviewDecision('REJECTED')}
              >
                Rechazar
              </button>
              <button
                type="button"
                className="success"
                onClick={() => void handleReviewDecision('APPROVED')}
              >
                Aprobar y acreditar +{reviewingSub.rewardCoins} 🪙
              </button>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={awardGoal !== null}
        title={awardGoal ? `Otorgar participación: ${awardGoal.title}` : ''}
        onClose={() => setAwardGoal(null)}
      >
        {awardGoal ? (
          <form onSubmit={handleAwardParticipation}>
            <div className="field">
              <label htmlFor="award-member">Destinatario</label>
              <select
                id="award-member"
                required
                value={awardMemberId}
                onChange={(e) => setAwardMemberId(e.target.value)}
              >
                {awardTargets.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.email})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="award-note">Motivo / evento</label>
              <input
                id="award-note"
                value={awardNote}
                onChange={(e) => setAwardNote(e.target.value)}
              />
            </div>
            <button type="submit" className="primary" style={{ width: '100%' }}>
              Acreditar +{awardGoal.rewardCoins} GoldyCoins
            </button>
          </form>
        ) : null}
      </Modal>
      <Modal
        open={confirmDeleteGoal !== null}
        title="¿Eliminar meta?"
        onClose={() => setConfirmDeleteGoal(null)}
      >
        {confirmDeleteGoal ? (
          <div>
            <p>
              Vas a eliminar <strong>{confirmDeleteGoal.title}</strong>. Si tiene entregas pendientes de revisión,
              deberás resolverlas primero o archivarla.
            </p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="secondary"
                autoFocus
                onClick={() => setConfirmDeleteGoal(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => void handleDeleteGoal()}
              >
                Sí, eliminar
              </button>
            </div>
          </div>
        ) : null}
      </Modal>
      <TimeQuestRunner
        workspaceId={workspace.id}
        goal={activeTimeQuest}
        liveTick={liveTick}
        onClose={() => setActiveTimeQuest(null)}
        onCompleted={async (result) => {
          if (result.status === 'APPROVED') {
            showToast(
              'success',
              `¡Time Quest aprobado automáticamente! +${result.coinsAwarded} GoldyCoins acreditadas.`,
            );
            playSound('coin_received');
            await onWalletUpdated();
          } else {
            showToast('info', 'Time Quest enviado a revisión manual.');
          }
          await loadData();
        }}
      />
    </section>
  );
}
