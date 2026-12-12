import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, apiRequest } from '../api';
import type {
  GoalItem,
  QuestPayload,
  QuizAnswer,
  QuizQuestion,
  SubmissionItem,
  TimeQuestItem,
  WorkspaceDetail,
} from '../types';
import { Modal } from './Modal';
import { TimeQuestRunner } from './TimeQuestRunner';

interface GoalsPanelProps {
  workspace: WorkspaceDetail;
  refreshKey?: number;
  onWalletUpdated: () => Promise<void>;
}

type DraftQuestion = {
  id: string;
  kind: 'MULTIPLE_CHOICE' | 'TRUE_FALSE' | 'OPEN_TEXT';
  prompt: string;
  points: number;
  optionsText: string;
  correctOptionIndex: number;
  correctBoolean: boolean;
  expectedAnswer: string;
};

function makeEmptyQuestion(idx: number): DraftQuestion {
  return {
    id: `q${idx}`,
    kind: 'MULTIPLE_CHOICE',
    prompt: '',
    points: 10,
    optionsText: 'Opción A\nOpción B',
    correctOptionIndex: 0,
    correctBoolean: true,
    expectedAnswer: '',
  };
}

function makeEmptyQuestItem(idx: number): TimeQuestItem {
  return {
    id: `t${idx}`,
    title: '',
    kind: 'TIMER',
    durationSeconds: 300,
  };
}

export function GoalsPanel({ workspace, refreshKey = 0, onWalletUpdated }: GoalsPanelProps) {
  const [goals, setGoals] = useState<GoalItem[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionItem[]>([]);
  const [groupFilter, setGroupFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'ARCHIVED' | 'ALL'>('ACTIVE');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create / Edit modal state
  const [showGoalModal, setShowGoalModal] = useState(false);
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState<'TASK' | 'CHALLENGE' | 'QUIZ' | 'PARTICIPATION' | 'TIME_QUEST'>('TASK');
  const [rewardCoins, setRewardCoins] = useState(25);
  const [groupId, setGroupId] = useState('');
  const [isRepeatable, setIsRepeatable] = useState(false);
  const [questions, setQuestions] = useState<DraftQuestion[]>([makeEmptyQuestion(1)]);
  const [strictFocus, setStrictFocus] = useState(true);
  const [graceSeconds, setGraceSeconds] = useState(0);
  const [questItems, setQuestItems] = useState<TimeQuestItem[]>([makeEmptyQuestItem(1)]);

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
      const qs = search.toString() ? `?${search.toString()}` : '';
      const [gList, sList] = await Promise.all([
        apiRequest<GoalItem[]>(`/workspaces/${workspace.id}/goals${qs}`),
        apiRequest<SubmissionItem[]>(`/workspaces/${workspace.id}/submissions`),
      ]);
      setGoals(gList);
      setSubmissions(sList);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error cargando metas');
    }
  }, [workspace.id, groupFilter, statusFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshKey]);

  function openCreateModal() {
    setEditingGoalId(null);
    setTitle('');
    setDescription('');
    setType('TASK');
    setRewardCoins(25);
    setGroupId('');
    setIsRepeatable(false);
    setQuestions([makeEmptyQuestion(1)]);
    setStrictFocus(true);
    setGraceSeconds(0);
    setQuestItems([makeEmptyQuestItem(1)]);
    setShowGoalModal(true);
  }

  function openEditModal(g: GoalItem) {
    setEditingGoalId(g.id);
    setTitle(g.title);
    setDescription(g.description);
    setType(g.type);
    setRewardCoins(g.rewardCoins);
    setGroupId(g.groupId ?? '');
    setIsRepeatable(g.isRepeatable);
    if (g.quizPayload?.questions?.length) {
      setQuestions(
        g.quizPayload.questions.map((q) => ({
          id: q.id,
          kind: q.kind,
          prompt: q.prompt,
          points: q.points,
          optionsText: q.kind === 'MULTIPLE_CHOICE' ? q.options.join('\n') : 'Opción A\nOpción B',
          correctOptionIndex: q.kind === 'MULTIPLE_CHOICE' ? (q.correctOptionIndex ?? 0) : 0,
          correctBoolean: q.kind === 'TRUE_FALSE' ? (q.correctBoolean ?? true) : true,
          expectedAnswer: q.kind === 'OPEN_TEXT' ? (q.expectedAnswer ?? '') : '',
        })),
      );
    } else {
      setQuestions([makeEmptyQuestion(1)]);
    }
    if (g.questPayload) {
      setStrictFocus(g.questPayload.strictFocus);
      setGraceSeconds(g.questPayload.graceSeconds);
      setQuestItems(g.questPayload.items);
    } else {
      setStrictFocus(true);
      setGraceSeconds(0);
      setQuestItems([makeEmptyQuestItem(1)]);
    }
    setShowGoalModal(true);
  }

  async function handleSaveGoal(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      let quizPayload:
        | {
            sourceMeta: { provider: 'MANUAL' };
            questions: QuizQuestion[];
          }
        | undefined;

      if (type === 'QUIZ') {
        quizPayload = {
          sourceMeta: { provider: 'MANUAL' },
          questions: questions.map((q) => {
            if (q.kind === 'MULTIPLE_CHOICE') {
              const options = q.optionsText
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean);
              return {
                id: q.id,
                kind: 'MULTIPLE_CHOICE',
                prompt: q.prompt,
                points: q.points,
                options,
                correctOptionIndex: Math.min(q.correctOptionIndex, Math.max(0, options.length - 1)),
              };
            }
            if (q.kind === 'TRUE_FALSE') {
              return {
                id: q.id,
                kind: 'TRUE_FALSE',
                prompt: q.prompt,
                points: q.points,
                correctBoolean: q.correctBoolean,
              };
            }
            return {
              id: q.id,
              kind: 'OPEN_TEXT',
              prompt: q.prompt,
              points: q.points,
              expectedAnswer: q.expectedAnswer.trim() || undefined,
            };
          }),
        };
      }

      let questPayload: QuestPayload | undefined;
      if (type === 'TIME_QUEST') {
        questPayload = {
          strictFocus,
          graceSeconds,
          items: questItems.map((it) => ({
            id: it.id,
            title: it.title,
            kind: it.kind,
            durationSeconds: it.kind === 'TIMER' ? Number(it.durationSeconds ?? 60) : null,
          })),
        };
      }

      if (editingGoalId) {
        await apiRequest(`/workspaces/${workspace.id}/goals/${editingGoalId}`, {
          method: 'PATCH',
          body: {
            title,
            description,
            rewardCoins,
            groupId: workspace.type === 'INSTITUTION' ? groupId || null : undefined,
            isRepeatable,
            quizPayload,
            questPayload,
          },
        });
        setNotice('Objetivo actualizado.');
      } else {
        await apiRequest(`/workspaces/${workspace.id}/goals`, {
          method: 'POST',
          body: {
            title,
            description,
            type,
            rewardCoins,
            groupId: groupId || null,
            isRepeatable,
            quizPayload,
            questPayload,
          },
        });
        setNotice('Objetivo creado correctamente.');
      }

      setShowGoalModal(false);
      setEditingGoalId(null);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el objetivo');
    }
  }

  async function handleToggleGoalStatus(g: GoalItem) {
    setError(null);
    setNotice(null);
    const nextStatus = g.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE';
    try {
      await apiRequest(`/workspaces/${workspace.id}/goals/${g.id}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      setNotice(nextStatus === 'ARCHIVED' ? 'Meta archivada.' : 'Meta reactivada.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cambiar el estado');
    }
  }

  async function handleDeleteGoal() {
    if (!confirmDeleteGoal) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/workspaces/${workspace.id}/goals/${confirmDeleteGoal.id}`, {
        method: 'DELETE',
      });
      setConfirmDeleteGoal(null);
      setNotice('Meta eliminada.');
      await loadData();
    } catch (err) {
      setConfirmDeleteGoal(null);
      setError(err instanceof ApiError ? err.message : 'No se pudo eliminar la meta');
    }
  }

  function openSubmitModal(goal: GoalItem) {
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
    setNotice(null);
    try {
      const body =
        activeGoal.type === 'QUIZ'
          ? { answersPayload: Object.values(quizAnswers) }
          : { evidenceText };

      await apiRequest(`/workspaces/${workspace.id}/goals/${activeGoal.id}/submit`, {
        method: 'POST',
        body,
      });

      setActiveGoal(null);
      setNotice('Entrega enviada a revisión manual.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error al enviar entrega');
    }
  }

  async function handleReviewDecision(decision: 'APPROVED' | 'REJECTED') {
    if (!reviewingSub) return;
    setError(null);
    setNotice(null);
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
      setNotice(
        decision === 'APPROVED'
          ? 'Entrega aprobada y GoldyCoins acreditadas.'
          : 'Entrega rechazada.',
      );
      await loadData();
      await onWalletUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error al revisar entrega');
    }
  }

  async function handleAwardParticipation(e: FormEvent) {
    e.preventDefault();
    if (!awardGoal || !awardMemberId) return;
    setError(null);
    setNotice(null);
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
      setNotice('GoldyCoins otorgadas por participación.');
      await loadData();
      await onWalletUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error al otorgar GoldyCoins');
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

          {canCreate ? (
            <button type="button" className="primary" onClick={openCreateModal}>
              + Nueva meta / quiz
            </button>
          ) : null}
        </div>
      </div>

      {error ? <div className="alert error">{error}</div> : null}
      {notice ? <div className="alert success">{notice}</div> : null}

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

          return (
            <article key={g.id} className="card" style={{ opacity: g.status === 'ARCHIVED' ? 0.72 : 1 }}>
              <div className="card-header">
                <div>
                  <span className="badge info">{g.type}</span>{' '}
                  {g.status === 'ARCHIVED' ? <span className="badge rejected">Archivada</span> : null}{' '}
                  {g.groupName ? <span className="badge">{g.groupName}</span> : null}
                  <h3 style={{ marginTop: '0.4rem' }}>{g.title}</h3>
                </div>
                <span className="coin-pill">🪙 +{g.rewardCoins}</span>
              </div>

              <p className="muted" style={{ marginTop: '0.25rem' }}>
                {g.description || 'Sin descripción adicional.'}
              </p>
              <p className="muted" style={{ fontSize: '0.82rem' }}>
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

          <label className="inline-check" style={{ marginBottom: '1rem' }}>
            <input
              type="checkbox"
              checked={isRepeatable}
              onChange={(e) => setIsRepeatable(e.target.checked)}
            />
            Permitir completar múltiples veces
          </label>

          {type === 'TIME_QUEST' ? (
            <div>
              <div className="quiz-box">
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
                <strong>Repertorio del Time Quest</strong>
                <button
                  type="button"
                  className="secondary"
                  onClick={() =>
                    setQuestItems((prev) => [...prev, makeEmptyQuestItem(prev.length + 1)])
                  }
                >
                  + Agregar paso
                </button>
              </div>

              {questItems.map((it, idx) => (
                <div key={it.id} className="quiz-box">
                  <div className="between" style={{ marginBottom: '0.4rem' }}>
                    <strong>Paso #{idx + 1}</strong>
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
                    <label htmlFor={`tq-kind-${idx}`}>Tipo de paso</label>
                    <select
                      id={`tq-kind-${idx}`}
                      value={it.kind}
                      onChange={(e) => {
                        const kind = e.target.value as TimeQuestItem['kind'];
                        setQuestItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, kind, durationSeconds: kind === 'TIMER' ? row.durationSeconds || 60 : null }
                              : row,
                          ),
                        );
                      }}
                    >
                      <option value="TIMER">Temporizador en foco (TIMER)</option>
                      <option value="CHECKLIST">Tarea de checklist (CHECKLIST)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor={`tq-title-${idx}`}>Nombre del paso</label>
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
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label htmlFor={`tq-dur-${idx}`}>Duración (segundos, mínimo 5)</label>
                      <input
                        id={`tq-dur-${idx}`}
                        type="number"
                        min={5}
                        max={14400}
                        required
                        value={it.durationSeconds ?? 60}
                        onChange={(e) =>
                          setQuestItems((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, durationSeconds: Number(e.target.value) } : row,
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
            <div>
              <div className="between" style={{ marginBottom: '0.5rem' }}>
                <strong>Preguntas y respuestas correctas</strong>
                <button
                  type="button"
                  className="secondary"
                  onClick={() =>
                    setQuestions((prev) => [...prev, makeEmptyQuestion(prev.length + 1)])
                  }
                >
                  + Agregar pregunta
                </button>
              </div>

              {questions.map((q, idx) => (
                <div key={q.id} className="quiz-box">
                  <div className="between" style={{ marginBottom: '0.5rem' }}>
                    <strong>Pregunta #{idx + 1}</strong>
                    {questions.length > 1 ? (
                      <button
                        type="button"
                        className="danger"
                        style={{ minHeight: '34px', padding: '0.25rem 0.6rem' }}
                        onClick={() =>
                          setQuestions((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        Quitar
                      </button>
                    ) : null}
                  </div>

                  <div className="field">
                    <label htmlFor={`q-kind-${idx}`}>Formato</label>
                    <select
                      id={`q-kind-${idx}`}
                      value={q.kind}
                      onChange={(e) => {
                        const kind = e.target.value as DraftQuestion['kind'];
                        setQuestions((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, kind } : item)),
                        );
                      }}
                    >
                      <option value="MULTIPLE_CHOICE">Opción múltiple</option>
                      <option value="TRUE_FALSE">Verdadero / Falso</option>
                      <option value="OPEN_TEXT">Respuesta abierta</option>
                    </select>
                  </div>

                  <div className="field">
                    <label htmlFor={`q-prompt-${idx}`}>Enunciado</label>
                    <input
                      id={`q-prompt-${idx}`}
                      required
                      value={q.prompt}
                      onChange={(e) =>
                        setQuestions((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, prompt: e.target.value } : item,
                          ),
                        )
                      }
                    />
                  </div>

                  {q.kind === 'MULTIPLE_CHOICE' ? (
                    <>
                      <div className="field">
                        <label htmlFor={`q-opts-${idx}`}>Opciones (una por línea)</label>
                        <textarea
                          id={`q-opts-${idx}`}
                          required
                          value={q.optionsText}
                          onChange={(e) =>
                            setQuestions((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, optionsText: e.target.value } : item,
                              ),
                            )
                          }
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`q-correct-idx-${idx}`}>
                          Índice de respuesta correcta (0 = primera línea)
                        </label>
                        <input
                          id={`q-correct-idx-${idx}`}
                          type="number"
                          min={0}
                          value={q.correctOptionIndex}
                          onChange={(e) =>
                            setQuestions((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, correctOptionIndex: Number(e.target.value) }
                                  : item,
                              ),
                            )
                          }
                        />
                      </div>
                    </>
                  ) : null}

                  {q.kind === 'TRUE_FALSE' ? (
                    <div className="field">
                      <label htmlFor={`q-tf-${idx}`}>Respuesta correcta</label>
                      <select
                        id={`q-tf-${idx}`}
                        value={q.correctBoolean ? 'true' : 'false'}
                        onChange={(e) =>
                          setQuestions((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, correctBoolean: e.target.value === 'true' }
                                : item,
                            ),
                          )
                        }
                      >
                        <option value="true">Verdadero</option>
                        <option value="false">Falso</option>
                      </select>
                    </div>
                  ) : null}

                  {q.kind === 'OPEN_TEXT' ? (
                    <div className="field">
                      <label htmlFor={`q-open-${idx}`}>Respuesta esperada de referencia</label>
                      <input
                        id={`q-open-${idx}`}
                        value={q.expectedAnswer}
                        onChange={(e) =>
                          setQuestions((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, expectedAnswer: e.target.value } : item,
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
        onClose={() => setActiveTimeQuest(null)}
        onCompleted={async () => {
          setNotice('Time Quest enviado a revisión manual.');
          await loadData();
        }}
      />
    </section>
  );
}
