import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTransaction, type Db } from '../db/index.ts';
import { applyCoinDelta } from '../lib/coins.ts';
import { newId } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { EventBus } from '../lib/events.ts';
import {
  evaluateQuizAnswers,
  quizAnswersSchema,
  quizPayloadSchema,
  sanitizeQuizForParticipant,
  type QuizPayload,
} from '../lib/quiz.ts';
import {
  createInitialLiveState,
  evaluateTimeQuestQuizItem,
  getRequiredTimerSeconds,
  parseLiveState,
  questPayloadSchema,
  sanitizeQuestForParticipant,
  timeQuestItemSubmissionSchema,
  type QuestPayload,
  type TimeQuestLiveState,
} from '../lib/timeQuest.ts';
import {
  createAuthenticateHook,
  isInstitutionStaff,
  loadWorkspaceContext,
  type WorkspaceContext,
} from '../plugins/auth.ts';

const DIFFICULTY_VALUES = ['COMMON', 'MEDIUM', 'HARD'] as const;

const createGoalSchema = z
  .object({
    groupId: z.string().min(1).nullable().optional(),
    title: z.string().trim().min(2).max(140),
    description: z.string().trim().max(2000).default(''),
    type: z.enum(['TASK', 'CHALLENGE', 'QUIZ', 'PARTICIPATION', 'TIME_QUEST']),
    difficulty: z.enum(DIFFICULTY_VALUES).default('COMMON'),
    rewardCoins: z.number().int().positive().max(1_000_000),
    isRepeatable: z.boolean().default(false),
    autoVerify: z.boolean().default(false),
    dueDate: z.string().trim().max(40).nullable().optional(),
    quizPayload: quizPayloadSchema.optional(),
    questPayload: questPayloadSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.type === 'QUIZ' && !val.quizPayload) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'quizPayload is required when type is QUIZ',
        path: ['quizPayload'],
      });
    }
    if (val.type === 'TIME_QUEST' && !val.questPayload) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'questPayload is required when type is TIME_QUEST',
        path: ['questPayload'],
      });
    }
  });

const updateGoalSchema = z.object({
  groupId: z.string().min(1).nullable().optional(),
  title: z.string().trim().min(2).max(140).optional(),
  description: z.string().trim().max(2000).optional(),
  difficulty: z.enum(DIFFICULTY_VALUES).optional(),
  rewardCoins: z.number().int().positive().max(1_000_000).optional(),
  isRepeatable: z.boolean().optional(),
  autoVerify: z.boolean().optional(),
  dueDate: z.string().trim().max(40).nullable().optional(),
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  quizPayload: quizPayloadSchema.optional(),
  questPayload: questPayloadSchema.optional(),
});

const submitGoalSchema = z.object({
  evidenceText: z.string().trim().max(4000).optional(),
  answersPayload: quizAnswersSchema.optional(),
});

const reviewSubmissionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  finalScore: z.number().min(0).max(100_000).optional(),
  reviewNote: z.string().trim().max(1000).optional(),
});

const awardGoalSchema = z.object({
  memberIds: z.array(z.string().min(1)).min(1).max(100),
  note: z.string().trim().max(500).optional(),
});

interface GoalRow {
  id: string;
  workspace_id: string;
  group_id: string | null;
  created_by_member_id: string;
  title: string;
  description: string;
  type: 'TASK' | 'CHALLENGE' | 'QUIZ' | 'PARTICIPATION' | 'TIME_QUEST';
  difficulty: (typeof DIFFICULTY_VALUES)[number];
  reward_coins: number;
  is_repeatable: number;
  auto_verify: number;
  due_date: string | null;
  status: 'ACTIVE' | 'ARCHIVED';
  quiz_payload: string | null;
  quest_payload: string | null;
  created_at: string;
}

const finishTimeQuestSchema = z.object({
  completedItemIds: z.array(z.string().min(1)).min(1),
  itemSubmissions: z.array(timeQuestItemSubmissionSchema).default([]),
  note: z.string().trim().max(1000).optional(),
});

const checkTimeQuestQuizSchema = z.object({
  itemId: z.string().min(1),
  answersPayload: quizAnswersSchema,
});

const abortTimeQuestSchema = z.object({
  outcome: z.enum(['STOPPED', 'FAILED']).default('STOPPED'),
  failReason: z.string().trim().max(300).optional(),
});

const liveProgressSchema = z.object({
  currentItemId: z.string().min(1).nullable().optional(),
  currentPhaseIndex: z.number().int().min(0).max(50).optional(),
  completedItemIds: z.array(z.string().min(1)).optional(),
  activeTimerItemId: z.string().min(1).nullable().optional(),
  activeTimerEndsAt: z.string().trim().max(40).nullable().optional(),
  requestLiveCheckItemId: z.string().min(1).optional(),
});

const liveDecisionSchema = z.object({
  itemId: z.string().min(1),
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().trim().max(500).optional(),
});

function canSuperviseGoal(ctx: WorkspaceContext, goal: Pick<GoalRow, 'created_by_member_id'>): boolean {
  if (ctx.isSuperAdmin) return true;
  if (ctx.workspace.type === 'COUPLE') {
    return goal.created_by_member_id === ctx.member?.id;
  }
  return isInstitutionStaff(ctx.member);
}

function getLiveAudienceUserIds(db: Db, workspaceId: string, workspaceType: string, extraUserId?: string): string[] {
  const roleFilter = workspaceType === 'COUPLE' ? '' : ` AND role IN ('INSTITUTION_ADMIN', 'TEACHER')`;
  const rows = db
    .prepare(`SELECT user_id FROM workspace_members WHERE workspace_id = ? AND status = 'ACTIVE'${roleFilter}`)
    .all(workspaceId) as Array<{ user_id: string }>;
  const ids = rows.map((r) => r.user_id);
  if (extraUserId) ids.push(extraUserId);
  return ids;
}

function emitLiveSessionUpdate(
  db: Db,
  eventBus: EventBus | undefined,
  input: {
    workspaceId: string;
    workspaceType: string;
    participantUserId: string;
    sessionId: string;
    goalId: string;
    status: string;
    title: string;
    body: string;
    payload?: Record<string, unknown>;
  },
): void {
  if (!eventBus) return;
  const audience = getLiveAudienceUserIds(db, input.workspaceId, input.workspaceType, input.participantUserId);
  eventBus.emitLive(audience, {
    workspaceId: input.workspaceId,
    type: 'TIME_QUEST_LIVE_UPDATE',
    title: input.title,
    body: input.body,
    payload: {
      sessionId: input.sessionId,
      goalId: input.goalId,
      status: input.status,
      ...(input.payload ?? {}),
    },
  });
}

function assertCanParticipateInGoal(db: Db, ctx: WorkspaceContext, goal: GoalRow): void {
  const member = ctx.member!;
  if (goal.status !== 'ACTIVE') {
    throw new AppError(409, 'GOAL_ARCHIVED', 'This goal is archived');
  }
  if (ctx.workspace.type === 'COUPLE') {
    if (goal.created_by_member_id === member.id) {
      throw new AppError(403, 'CANNOT_SUBMIT_OWN_GOAL', 'You cannot submit an evidence for a goal you created');
    }
  } else {
    if (member.role !== 'STUDENT') {
      throw new AppError(403, 'STUDENTS_ONLY_SUBMIT', 'Only students can submit goals in an institution');
    }
    if (goal.group_id) {
      const enrolled = db
        .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND member_id = ?')
        .get(goal.group_id, member.id);
      if (!enrolled) {
        throw new AppError(403, 'NOT_ENROLLED_IN_GROUP', 'You are not enrolled in this group');
      }
    }
  }

  if (goal.is_repeatable === 0) {
    const existingSub = db
      .prepare(
        `SELECT id FROM goal_submissions
         WHERE goal_id = ? AND member_id = ? AND status IN ('PENDING_REVIEW', 'APPROVED')`,
      )
      .get(goal.id, member.id);
    if (existingSub) {
      throw new AppError(409, 'GOAL_ALREADY_SUBMITTED', 'You have already submitted or completed this goal');
    }
  }
}

function notifySubmissionCreated(
  db: Db,
  eventBus: EventBus | undefined,
  ctx: WorkspaceContext,
  goal: GoalRow,
  submissionId: string,
): void {
  if (!eventBus) return;
  if (ctx.workspace.type === 'COUPLE') {
    const creator = db
      .prepare('SELECT user_id FROM workspace_members WHERE id = ?')
      .get(goal.created_by_member_id) as { user_id: string } | undefined;
    if (creator) {
      eventBus.notifyUser(db, {
        userId: creator.user_id,
        workspaceId: ctx.workspace.id,
        type: 'SUBMISSION_CREATED',
        title: 'Nueva entrega para revisar',
        body: `${ctx.user.name} completó "${goal.title}".`,
        payload: { goalId: goal.id, submissionId },
      });
    }
  } else {
    eventBus.notifyWorkspaceMembers(db, {
      workspaceId: ctx.workspace.id,
      roles: ['INSTITUTION_ADMIN', 'TEACHER'],
      type: 'SUBMISSION_CREATED',
      title: 'Nueva entrega de estudiante',
      body: `${ctx.user.name} envió "${goal.title}" para revisión.`,
      payload: { goalId: goal.id, submissionId },
    });
  }
}

type GoalWithMetaRow = GoalRow & { creator_name: string; group_name: string | null };

function serializeGoal(g: GoalWithMetaRow, ctx: WorkspaceContext) {
  const parsedQuiz = g.quiz_payload ? (JSON.parse(g.quiz_payload) as QuizPayload) : null;
  const parsedQuest = g.quest_payload ? (JSON.parse(g.quest_payload) as QuestPayload) : null;
  const canSeeAnswers =
    ctx.isSuperAdmin ||
    isInstitutionStaff(ctx.member) ||
    (ctx.workspace.type === 'COUPLE' && g.created_by_member_id === ctx.member?.id);

  return {
    id: g.id,
    workspaceId: g.workspace_id,
    groupId: g.group_id,
    groupName: g.group_name,
    createdByMemberId: g.created_by_member_id,
    creatorName: g.creator_name,
    title: g.title,
    description: g.description,
    type: g.type,
    difficulty: g.difficulty ?? 'COMMON',
    rewardCoins: g.reward_coins,
    isRepeatable: g.is_repeatable === 1,
    autoVerify: g.auto_verify === 1,
    dueDate: g.due_date,
    status: g.status,
    quizPayload: parsedQuiz ? (canSeeAnswers ? parsedQuiz : sanitizeQuizForParticipant(parsedQuiz)) : null,
    questPayload: parsedQuest ? (canSeeAnswers ? parsedQuest : sanitizeQuestForParticipant(parsedQuest)) : null,
    createdAt: g.created_at,
  };
}

function assertGoalEditable(ctx: WorkspaceContext, goal: GoalRow, actionLabel: string): void {
  const canEdit =
    (ctx.workspace.type === 'COUPLE' && goal.created_by_member_id === ctx.member?.id) ||
    (ctx.workspace.type === 'INSTITUTION' && isInstitutionStaff(ctx.member));

  if (!canEdit) {
    throw new AppError(403, 'FORBIDDEN', `You cannot ${actionLabel} this goal`);
  }
}

export function registerGoalRoutes(app: FastifyInstance, db: Db, eventBus?: EventBus): void {
  const authenticate = createAuthenticateHook(db);

  app.post(
    '/api/v1/workspaces/:wid/goals',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request, reply) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid);

      if (ctx.workspace.type === 'INSTITUTION' && !isInstitutionStaff(ctx.member)) {
        throw new AppError(403, 'FORBIDDEN', 'Only institution admins or teachers can create goals');
      }

      const body = createGoalSchema.parse(request.body);
      const groupId = body.groupId ?? null;

      if (groupId) {
        if (ctx.workspace.type !== 'INSTITUTION') {
          throw new AppError(400, 'INSTITUTION_ONLY', 'groupId is only supported in institution workspaces');
        }
        const group = db.prepare('SELECT id FROM groups WHERE id = ? AND workspace_id = ?').get(groupId, wid);
        if (!group) {
          throw new AppError(404, 'GROUP_NOT_FOUND', 'Group not found in this institution');
        }
      }

      const goalId = newId();
      db.prepare(
        `INSERT INTO goals (
          id, workspace_id, group_id, created_by_member_id, title, description,
          type, difficulty, reward_coins, is_repeatable, auto_verify, due_date, status, quiz_payload, quest_payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
      ).run(
        goalId,
        wid,
        groupId,
        ctx.member!.id,
        body.title,
        body.description,
        body.type,
        body.difficulty,
        body.rewardCoins,
        body.isRepeatable ? 1 : 0,
        body.autoVerify ? 1 : 0,
        body.dueDate ?? null,
        body.quizPayload ? JSON.stringify(body.quizPayload) : null,
        body.questPayload ? JSON.stringify(body.questPayload) : null,
      );

      if (eventBus) {
        eventBus.notifyWorkspaceMembers(db, {
          workspaceId: wid,
          excludeUserId: ctx.user.id,
          groupId,
          type: 'GOAL_CREATED',
          title: 'Nueva meta disponible',
          body: `${ctx.user.name} publicó "${body.title}" (+${body.rewardCoins} GoldyCoins).`,
          payload: { goalId, type: body.type, difficulty: body.difficulty, rewardCoins: body.rewardCoins },
        });
      }

      return reply.status(201).send({
        data: {
          id: goalId,
          workspaceId: wid,
          groupId,
          createdByMemberId: ctx.member!.id,
          title: body.title,
          description: body.description,
          type: body.type,
          difficulty: body.difficulty,
          rewardCoins: body.rewardCoins,
          isRepeatable: body.isRepeatable,
          autoVerify: body.autoVerify,
          dueDate: body.dueDate ?? null,
          status: 'ACTIVE',
          quizPayload: body.quizPayload ?? null,
          questPayload: body.questPayload ?? null,
        },
      });
    },
  );

  app.get(
    '/api/v1/workspaces/:wid/goals',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });
      const query = request.query as { groupId?: string; type?: string; status?: string; difficulty?: string };

      const conditions = ['g.workspace_id = ?'];
      const params: Array<string> = [wid];

      if (query.groupId) {
        conditions.push('g.group_id = ?');
        params.push(query.groupId);
      }
      if (query.type) {
        conditions.push('g.type = ?');
        params.push(query.type);
      }
      if (query.difficulty) {
        conditions.push('g.difficulty = ?');
        params.push(query.difficulty);
      }
      if (query.status) {
        conditions.push('g.status = ?');
        params.push(query.status);
      }
      if (ctx.workspace.type === 'INSTITUTION' && ctx.member?.role === 'STUDENT') {
        conditions.push(
          `(g.group_id IS NULL OR g.group_id IN (SELECT group_id FROM group_members WHERE member_id = ?))`,
        );
        params.push(ctx.member.id);
      }

      const rows = db
        .prepare(
          `SELECT g.*, u.name as creator_name, grp.name as group_name
           FROM goals g
           JOIN workspace_members wm ON wm.id = g.created_by_member_id
           JOIN users u ON u.id = wm.user_id
           LEFT JOIN groups grp ON grp.id = g.group_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY g.created_at DESC`,
        )
        .all(...params) as unknown as GoalWithMetaRow[];

      return {
        data: rows.map((g) => serializeGoal(g, ctx)),
      };
    },
  );

  app.get(
    '/api/v1/workspaces/:wid/goals/:goalId',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request) => {
      const { wid, goalId } = request.params as { wid: string; goalId: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });

      const goal = db
        .prepare(
          `SELECT g.*, u.name as creator_name, grp.name as group_name
           FROM goals g
           JOIN workspace_members wm ON wm.id = g.created_by_member_id
           JOIN users u ON u.id = wm.user_id
           LEFT JOIN groups grp ON grp.id = g.group_id
           WHERE g.id = ? AND g.workspace_id = ?`,
        )
        .get(goalId, wid) as unknown as GoalWithMetaRow | undefined;

      if (!goal) {
        throw new AppError(404, 'GOAL_NOT_FOUND', 'Goal not found');
      }

      if (ctx.workspace.type === 'INSTITUTION' && ctx.member?.role === 'STUDENT' && goal.group_id) {
        const enrolled = db
          .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND member_id = ?')
          .get(goal.group_id, ctx.member.id);
        if (!enrolled) {
          throw new AppError(403, 'NOT_ENROLLED_IN_GROUP', 'You are not enrolled in this group');
        }
      }

      return { data: serializeGoal(goal, ctx) };
    },
  );

  app.patch(
    '/api/v1/workspaces/:wid/goals/:goalId',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request) => {
      const { wid, goalId } = request.params as { wid: string; goalId: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const goal = db
        .prepare('SELECT * FROM goals WHERE id = ? AND workspace_id = ?')
        .get(goalId, wid) as GoalRow | undefined;

      if (!goal) {
        throw new AppError(404, 'GOAL_NOT_FOUND', 'Goal not found');
      }

      assertGoalEditable(ctx, goal, 'edit');

      const body = updateGoalSchema.parse(request.body);
      const nextGroupId = body.groupId === undefined ? goal.group_id : body.groupId;

      if (nextGroupId) {
        if (ctx.workspace.type !== 'INSTITUTION') {
          throw new AppError(400, 'INSTITUTION_ONLY', 'groupId is only supported in institution workspaces');
        }
        const group = db.prepare('SELECT id FROM groups WHERE id = ? AND workspace_id = ?').get(nextGroupId, wid);
        if (!group) {
          throw new AppError(404, 'GROUP_NOT_FOUND', 'Group not found in this institution');
        }
      }

      if (body.quizPayload !== undefined && goal.type !== 'QUIZ') {
        throw new AppError(400, 'QUIZ_ONLY_PAYLOAD', 'quizPayload can only be updated on QUIZ goals');
      }
      if (body.questPayload !== undefined && goal.type !== 'TIME_QUEST') {
        throw new AppError(400, 'TIME_QUEST_ONLY_PAYLOAD', 'questPayload can only be updated on TIME_QUEST goals');
      }

      const nextTitle = body.title ?? goal.title;
      const nextDescription = body.description ?? goal.description;
      const nextDifficulty = body.difficulty ?? goal.difficulty ?? 'COMMON';
      const nextRewardCoins = body.rewardCoins ?? goal.reward_coins;
      const nextIsRepeatable = body.isRepeatable === undefined ? goal.is_repeatable : body.isRepeatable ? 1 : 0;
      const nextAutoVerify = body.autoVerify === undefined ? goal.auto_verify : body.autoVerify ? 1 : 0;
      const nextDueDate = body.dueDate === undefined ? goal.due_date : body.dueDate;
      const nextStatus = body.status ?? goal.status;
      const nextQuizPayload =
        body.quizPayload !== undefined ? JSON.stringify(body.quizPayload) : goal.quiz_payload;
      const nextQuestPayload =
        body.questPayload !== undefined ? JSON.stringify(body.questPayload) : goal.quest_payload;

      db.prepare(
        `UPDATE goals
         SET group_id = ?, title = ?, description = ?, difficulty = ?, reward_coins = ?,
             is_repeatable = ?, auto_verify = ?, due_date = ?, status = ?, quiz_payload = ?, quest_payload = ?
         WHERE id = ?`,
      ).run(
        nextGroupId,
        nextTitle,
        nextDescription,
        nextDifficulty,
        nextRewardCoins,
        nextIsRepeatable,
        nextAutoVerify,
        nextDueDate,
        nextStatus,
        nextQuizPayload,
        nextQuestPayload,
        goalId,
      );

      const updated = db
        .prepare(
          `SELECT g.*, u.name as creator_name, grp.name as group_name
           FROM goals g
           JOIN workspace_members wm ON wm.id = g.created_by_member_id
           JOIN users u ON u.id = wm.user_id
           LEFT JOIN groups grp ON grp.id = g.group_id
           WHERE g.id = ?`,
        )
        .get(goalId) as unknown as GoalWithMetaRow;

      return { data: serializeGoal(updated, ctx) };
    },
  );

  app.delete(
    '/api/v1/workspaces/:wid/goals/:goalId',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request) => {
      const { wid, goalId } = request.params as { wid: string; goalId: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const goal = db
        .prepare('SELECT * FROM goals WHERE id = ? AND workspace_id = ?')
        .get(goalId, wid) as GoalRow | undefined;

      if (!goal) {
        throw new AppError(404, 'GOAL_NOT_FOUND', 'Goal not found');
      }

      assertGoalEditable(ctx, goal, 'delete');

      const pendingSub = db
        .prepare(`SELECT 1 FROM goal_submissions WHERE goal_id = ? AND status = 'PENDING_REVIEW' LIMIT 1`)
        .get(goalId);
      if (pendingSub) {
        throw new AppError(
          409,
          'GOAL_HAS_PENDING_SUBMISSIONS',
          'Resolve pending submissions before deleting this goal (or archive it instead)',
        );
      }

      db.prepare('DELETE FROM goals WHERE id = ? AND workspace_id = ?').run(goalId, wid);
      return { data: { id: goalId, deleted: true } };
    },
  );

  app.post(
    '/api/v1/workspaces/:wid/goals/:goalId/submit',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request, reply) => {
      const { wid, goalId } = request.params as { wid: string; goalId: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const member = ctx.member!;

      const goal = db
        .prepare('SELECT * FROM goals WHERE id = ? AND workspace_id = ?')
        .get(goalId, wid) as GoalRow | undefined;

      if (!goal) {
        throw new AppError(404, 'GOAL_NOT_FOUND', 'Goal not found');
      }
      if (goal.type === 'PARTICIPATION') {
        throw new AppError(400, 'PARTICIPATION_AWARD_ONLY', 'Participation goals are awarded directly by staff/creator');
      }
      if (goal.type === 'TIME_QUEST') {
        throw new AppError(400, 'TIME_QUEST_USE_SESSION', 'Time Quest goals must be completed through a timer session');
      }

      assertCanParticipateInGoal(db, ctx, goal);

      const body = submitGoalSchema.parse(request.body);
      let suggestedScore: number | null = null;
      let answersJson: string | null = null;
      let quizPassed: boolean | null = null;
      let quizPercent: number | null = null;
      let minPassPercent: number | null = null;

      if (goal.type === 'QUIZ') {
        if (!goal.quiz_payload || !body.answersPayload) {
          throw new AppError(400, 'ANSWERS_REQUIRED', 'answersPayload is required for QUIZ goals');
        }
        const quiz = JSON.parse(goal.quiz_payload) as QuizPayload;
        const evalResult = evaluateQuizAnswers(quiz, body.answersPayload);
        suggestedScore = evalResult.suggestedScore;
        answersJson = JSON.stringify(body.answersPayload);
        quizPercent =
          evalResult.maxScore > 0 ? Math.round((evalResult.suggestedScore / evalResult.maxScore) * 100) : 100;
        if (quiz.minPassPercent !== undefined) {
          minPassPercent = quiz.minPassPercent;
          quizPassed = quizPercent >= quiz.minPassPercent;
        } else if (quiz.passingScore !== undefined) {
          quizPassed = evalResult.suggestedScore >= quiz.passingScore;
        } else {
          minPassPercent = 70;
          quizPassed = quizPercent >= 70;
        }
      } else if (!body.evidenceText) {
        throw new AppError(400, 'EVIDENCE_REQUIRED', 'evidenceText is required for task/challenge submissions');
      }

      const submissionId = newId();
      const isAutoVerify = goal.auto_verify === 1;
      const autoStatus: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' = !isAutoVerify
        ? 'PENDING_REVIEW'
        : goal.type === 'QUIZ' && quizPassed === false
          ? 'REJECTED'
          : 'APPROVED';

      const txResult = withTransaction(db, () => {
        const coinsAwarded = autoStatus === 'APPROVED' ? goal.reward_coins : 0;
        const reviewNote = !isAutoVerify
          ? null
          : autoStatus === 'APPROVED'
            ? 'Corroboración automática aprobada'
            : `Corroboración automática: obtuviste ${quizPercent ?? 0}%${minPassPercent !== null ? ` (mínimo ${minPassPercent}%)` : ''}`;

        db.prepare(
          `INSERT INTO goal_submissions (
            id, goal_id, workspace_id, member_id, status, evidence_text, answers_payload,
            suggested_score, final_score, coins_awarded, review_note, reviewed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          submissionId,
          goalId,
          wid,
          member.id,
          autoStatus,
          body.evidenceText ?? null,
          answersJson,
          suggestedScore,
          isAutoVerify ? suggestedScore : null,
          coinsAwarded,
          reviewNote,
          isAutoVerify ? new Date().toISOString() : null,
        );

        let balanceAfter: number | null = null;
        if (autoStatus === 'APPROVED') {
          const delta = applyCoinDelta(db, {
            workspaceId: wid,
            memberId: member.id,
            amount: coinsAwarded,
            type: 'GOAL_REWARD',
            referenceType: 'GOAL_SUBMISSION',
            referenceId: submissionId,
            description: `Corroboración automática: ${goal.title}`,
            createdByMemberId: member.id,
          });
          balanceAfter = delta.balanceAfter;
        }

        return { coinsAwarded, balanceAfter, reviewNote };
      });

      if (autoStatus === 'PENDING_REVIEW') {
        notifySubmissionCreated(db, eventBus, ctx, goal, submissionId);
      } else if (autoStatus === 'APPROVED' && eventBus) {
        eventBus.notifyUser(db, {
          userId: ctx.user.id,
          workspaceId: wid,
          type: 'COINS_RECEIVED',
          title: '¡Recibiste GoldyCoins!',
          body: `Ganaste +${txResult.coinsAwarded} GoldyCoins automáticamente por "${goal.title}".`,
          payload: { amount: txResult.coinsAwarded, balanceAfter: txResult.balanceAfter },
        });
      }

      return reply.status(201).send({
        data: {
          id: submissionId,
          goalId,
          memberId: member.id,
          status: autoStatus,
          suggestedScore,
          coinsAwarded: txResult.coinsAwarded,
          balanceAfter: txResult.balanceAfter,
          quizPercent,
          minPassPercent,
          reviewNote: txResult.reviewNote,
        },
      });
    },
  );

  app.post(
    '/api/v1/workspaces/:wid/goals/:goalId/time-quest/start',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request, reply) => {
      const { wid, goalId } = request.params as { wid: string; goalId: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const member = ctx.member!;

      const goal = db
        .prepare('SELECT * FROM goals WHERE id = ? AND workspace_id = ?')
        .get(goalId, wid) as GoalRow | undefined;

      if (!goal) {
        throw new AppError(404, 'GOAL_NOT_FOUND', 'Goal not found');
      }
      if (goal.type !== 'TIME_QUEST' || !goal.quest_payload) {
        throw new AppError(400, 'NOT_A_TIME_QUEST', 'This goal is not a TIME_QUEST');
      }

      assertCanParticipateInGoal(db, ctx, goal);

      const questPayload = JSON.parse(goal.quest_payload) as QuestPayload;
      const requiredTimerSeconds = getRequiredTimerSeconds(questPayload);
      const sessionId = newId();
      const startedAt = new Date().toISOString();
      const initialLiveState = createInitialLiveState(questPayload, startedAt);

      withTransaction(db, () => {
        db.prepare(
          `UPDATE time_quest_sessions
           SET status = 'STOPPED', ended_at = datetime('now')
           WHERE goal_id = ? AND member_id = ? AND status = 'RUNNING'`,
        ).run(goalId, member.id);

        db.prepare(
          `INSERT INTO time_quest_sessions (id, goal_id, workspace_id, member_id, status, started_at, live_state)
           VALUES (?, ?, ?, ?, 'RUNNING', ?, ?)`,
        ).run(sessionId, goalId, wid, member.id, startedAt, JSON.stringify(initialLiveState));
      });

      emitLiveSessionUpdate(db, eventBus, {
        workspaceId: wid,
        workspaceType: ctx.workspace.type,
        participantUserId: ctx.user.id,
        sessionId,
        goalId,
        status: 'RUNNING',
        title: 'Time Quest en vivo iniciado',
        body: `${ctx.user.name} inició "${goal.title}".`,
      });

      return reply.status(201).send({
        data: {
          sessionId,
          goalId,
          startedAt,
          requiredTimerSeconds,
          liveState: initialLiveState,
          questPayload: sanitizeQuestForParticipant(questPayload),
        },
      });
    },
  );

  app.get(
    '/api/v1/workspaces/:wid/time-quest/live',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });

      const conditions = ['s.workspace_id = ?'];
      const params: string[] = [wid];
      if (ctx.workspace.type === 'INSTITUTION' && ctx.member?.role === 'STUDENT') {
        conditions.push('s.member_id = ?');
        params.push(ctx.member.id);
      }

      const rows = db
        .prepare(
          `SELECT s.id AS session_id, s.goal_id, s.member_id AS participant_member_id,
                  s.status, s.started_at, s.ended_at, s.elapsed_seconds, s.fail_reason, s.live_state,
                  g.title AS goal_title, g.difficulty AS goal_difficulty, g.reward_coins,
                  g.created_by_member_id, g.quest_payload,
                  u.name AS participant_name, u.avatar_url AS participant_avatar_url
           FROM time_quest_sessions s
           JOIN goals g ON g.id = s.goal_id
           JOIN workspace_members wm ON wm.id = s.member_id
           JOIN users u ON u.id = wm.user_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY CASE WHEN s.status = 'RUNNING' THEN 0 ELSE 1 END, s.started_at DESC
           LIMIT 20`,
        )
        .all(...params) as Array<{
        session_id: string;
        goal_id: string;
        participant_member_id: string;
        status: 'RUNNING' | 'COMPLETED' | 'FAILED' | 'STOPPED';
        started_at: string;
        ended_at: string | null;
        elapsed_seconds: number;
        fail_reason: string | null;
        live_state: string | null;
        goal_title: string;
        goal_difficulty: (typeof DIFFICULTY_VALUES)[number];
        reward_coins: number;
        created_by_member_id: string;
        quest_payload: string | null;
        participant_name: string;
        participant_avatar_url: string | null;
      }>;

      return {
        data: rows.map((r) => {
          const parsedQuest = r.quest_payload ? (JSON.parse(r.quest_payload) as QuestPayload) : null;
          const canEvaluate = canSuperviseGoal(ctx, { created_by_member_id: r.created_by_member_id });
          const questPayload = parsedQuest
            ? canEvaluate
              ? parsedQuest
              : sanitizeQuestForParticipant(parsedQuest)
            : null;
          return {
            sessionId: r.session_id,
            goalId: r.goal_id,
            goalTitle: r.goal_title,
            goalDifficulty: r.goal_difficulty,
            rewardCoins: r.reward_coins,
            createdByMemberId: r.created_by_member_id,
            participantMemberId: r.participant_member_id,
            participantName: r.participant_name,
            participantAvatarUrl: r.participant_avatar_url,
            status: r.status,
            startedAt: r.started_at,
            endedAt: r.ended_at,
            elapsedSeconds: r.elapsed_seconds,
            failReason: r.fail_reason,
            canEvaluateLive: canEvaluate,
            questPayload,
            liveState: parseLiveState(r.live_state, parsedQuest ?? undefined),
          };
        }),
      };
    },
  );

  app.post(
    '/api/v1/workspaces/:wid/goals/:goalId/time-quest/:sessionId/progress',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request) => {
      const { wid, goalId, sessionId } = request.params as { wid: string; goalId: string; sessionId: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const member = ctx.member!;
      const body = liveProgressSchema.parse(request.body ?? {});

      const goal = db
        .prepare('SELECT * FROM goals WHERE id = ? AND workspace_id = ? AND type = ?')
        .get(goalId, wid, 'TIME_QUEST') as GoalRow | undefined;

      if (!goal || !goal.quest_payload) {
        throw new AppError(404, 'GOAL_NOT_FOUND', 'Time Quest goal not found');
      }

      const questPayload = JSON.parse(goal.quest_payload) as QuestPayload;
      const liveTestIds = new Set(questPayload.items.filter((i) => i.kind === 'LIVE_TEST').map((i) => i.id));
      const now = new Date().toISOString();

      let requestedPhaseTitle: string | null = null;
      const nextState = withTransaction(db, () => {
        const session = db
          .prepare(
            `SELECT id, status, live_state FROM time_quest_sessions
             WHERE id = ? AND goal_id = ? AND workspace_id = ? AND member_id = ?`,
          )
          .get(sessionId, goalId, wid, member.id) as
          | { id: string; status: string; live_state: string | null }
          | undefined;

        if (!session) {
          throw new AppError(404, 'SESSION_NOT_FOUND', 'Time Quest session not found');
        }
        if (session.status !== 'RUNNING') {
          throw new AppError(409, 'SESSION_NOT_RUNNING', `Session already ended with status ${session.status}`);
        }

        const current = parseLiveState(session.live_state, questPayload);
        const approvedLiveIds = new Set(
          Object.entries(current.liveCheckStatus)
            .filter(([, entry]) => entry.status === 'APPROVED')
            .map(([id]) => id),
        );

        let completed = current.completedItemIds;
        if (body.completedItemIds !== undefined) {
          const validItemIds = new Set(questPayload.items.map((i) => i.id));
          const merged = new Set<string>(approvedLiveIds);
          for (const id of body.completedItemIds) {
            if (validItemIds.has(id) && (!liveTestIds.has(id) || approvedLiveIds.has(id))) {
              merged.add(id);
            }
          }
          completed = Array.from(merged);
        }

        const liveCheckStatus = { ...current.liveCheckStatus };
        if (body.requestLiveCheckItemId) {
          const reqItem = questPayload.items.find(
            (i) => i.id === body.requestLiveCheckItemId && i.kind === 'LIVE_TEST',
          );
          if (!reqItem) {
            throw new AppError(404, 'LIVE_TEST_ITEM_NOT_FOUND', 'LIVE_TEST phase not found in this quest');
          }
          const prevStatus = liveCheckStatus[reqItem.id]?.status;
          if (prevStatus !== 'APPROVED') {
            if (prevStatus !== 'WAITING') {
              requestedPhaseTitle = reqItem.title;
            }
            liveCheckStatus[reqItem.id] = {
              status: 'WAITING',
              note: null,
              reviewedByName: null,
              updatedAt: now,
            };
          }
        }

        const updated: TimeQuestLiveState = {
          currentItemId: body.currentItemId !== undefined ? body.currentItemId : current.currentItemId,
          currentPhaseIndex:
            body.currentPhaseIndex !== undefined ? body.currentPhaseIndex : current.currentPhaseIndex,
          completedItemIds: completed,
          activeTimerItemId:
            body.activeTimerItemId !== undefined ? body.activeTimerItemId : current.activeTimerItemId,
          activeTimerEndsAt:
            body.activeTimerEndsAt !== undefined ? body.activeTimerEndsAt : current.activeTimerEndsAt,
          liveCheckStatus,
          updatedAt: now,
        };

        db.prepare('UPDATE time_quest_sessions SET live_state = ? WHERE id = ?').run(
          JSON.stringify(updated),
          sessionId,
        );

        return updated;
      });

      if (requestedPhaseTitle && eventBus) {
        if (ctx.workspace.type === 'COUPLE') {
          const creator = db
            .prepare('SELECT user_id FROM workspace_members WHERE id = ?')
            .get(goal.created_by_member_id) as { user_id: string } | undefined;
          if (creator) {
            eventBus.notifyUser(db, {
              userId: creator.user_id,
              workspaceId: wid,
              type: 'TIME_QUEST_LIVE_UPDATE',
              title: 'Prueba en vivo lista',
              body: `${ctx.user.name} está esperando tu evaluación en "${requestedPhaseTitle}" (${goal.title}).`,
              payload: { sessionId, goalId, itemId: body.requestLiveCheckItemId, liveCheckRequested: true },
            });
          }
        } else {
          eventBus.notifyWorkspaceMembers(db, {
            workspaceId: wid,
            roles: ['INSTITUTION_ADMIN', 'TEACHER'],
            type: 'TIME_QUEST_LIVE_UPDATE',
            title: 'Prueba en vivo lista',
            body: `${ctx.user.name} espera evaluación en "${requestedPhaseTitle}" (${goal.title}).`,
            payload: { sessionId, goalId, itemId: body.requestLiveCheckItemId, liveCheckRequested: true },
          });
        }
      }

      emitLiveSessionUpdate(db, eventBus, {
        workspaceId: wid,
        workspaceType: ctx.workspace.type,
        participantUserId: ctx.user.id,
        sessionId,
        goalId,
        status: 'RUNNING',
        title: 'Progreso en vivo',
        body: `${ctx.user.name} actualizó su avance en "${goal.title}".`,
        payload: { liveState: nextState },
      });

      return { data: { sessionId, liveState: nextState } };
    },
  );

  app.post(
    '/api/v1/workspaces/:wid/goals/:goalId/time-quest/:sessionId/live-decision',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request) => {
      const { wid, goalId, sessionId } = request.params as { wid: string; goalId: string; sessionId: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });
      const body = liveDecisionSchema.parse(request.body);

      const goal = db
        .prepare('SELECT * FROM goals WHERE id = ? AND workspace_id = ? AND type = ?')
        .get(goalId, wid, 'TIME_QUEST') as GoalRow | undefined;

      if (!goal || !goal.quest_payload) {
        throw new AppError(404, 'GOAL_NOT_FOUND', 'Time Quest goal not found');
      }
      if (!canSuperviseGoal(ctx, goal)) {
        throw new AppError(403, 'FORBIDDEN', 'Only the goal creator or institution staff can evaluate live tests');
      }

      const questPayload = JSON.parse(goal.quest_payload) as QuestPayload;
      const targetIdx = questPayload.items.findIndex((i) => i.id === body.itemId && i.kind === 'LIVE_TEST');
      if (targetIdx === -1) {
        throw new AppError(404, 'LIVE_TEST_ITEM_NOT_FOUND', 'LIVE_TEST phase not found in this quest');
      }
      const targetItem = questPayload.items[targetIdx];
      const now = new Date().toISOString();

      const updated = withTransaction(db, () => {
        const row = db
          .prepare(
            `SELECT s.id, s.status, s.live_state, wm.user_id AS participant_user_id
             FROM time_quest_sessions s
             JOIN workspace_members wm ON wm.id = s.member_id
             WHERE s.id = ? AND s.goal_id = ? AND s.workspace_id = ?`,
          )
          .get(sessionId, goalId, wid) as
          | { id: string; status: string; live_state: string | null; participant_user_id: string }
          | undefined;

        if (!row) {
          throw new AppError(404, 'SESSION_NOT_FOUND', 'Time Quest session not found');
        }
        if (row.status !== 'RUNNING') {
          throw new AppError(409, 'SESSION_NOT_RUNNING', `Session already ended with status ${row.status}`);
        }

        const current = parseLiveState(row.live_state, questPayload);
        const completedSet = new Set(current.completedItemIds);
        if (body.decision === 'APPROVED') {
          completedSet.add(body.itemId);
        } else {
          completedSet.delete(body.itemId);
        }

        const completedItemIds = Array.from(completedSet);
        let nextIdx = current.currentPhaseIndex;
        let nextItemId = current.currentItemId;
        if (body.decision === 'APPROVED') {
          const upcomingIdx = questPayload.items.findIndex((it) => !completedSet.has(it.id));
          if (upcomingIdx >= 0) {
            nextIdx = upcomingIdx;
            nextItemId = questPayload.items[upcomingIdx].id;
          } else {
            nextIdx = questPayload.items.length - 1;
            nextItemId = questPayload.items[nextIdx]?.id ?? null;
          }
        }

        const nextLiveState: TimeQuestLiveState = {
          ...current,
          currentPhaseIndex: nextIdx,
          currentItemId: nextItemId,
          completedItemIds,
          liveCheckStatus: {
            ...current.liveCheckStatus,
            [body.itemId]: {
              status: body.decision,
              note: body.note ?? null,
              reviewedByName: ctx.user.name,
              updatedAt: now,
            },
          },
          updatedAt: now,
        };

        db.prepare('UPDATE time_quest_sessions SET live_state = ? WHERE id = ?').run(
          JSON.stringify(nextLiveState),
          sessionId,
        );

        return { nextLiveState, participantUserId: row.participant_user_id };
      });

      if (eventBus) {
        eventBus.notifyUser(db, {
          userId: updated.participantUserId,
          workspaceId: wid,
          type: 'TIME_QUEST_LIVE_UPDATE',
          title:
            body.decision === 'APPROVED'
              ? `Prueba en vivo aprobada: ${targetItem.title}`
              : `Prueba en vivo no aprobada: ${targetItem.title}`,
          body:
            body.decision === 'APPROVED'
              ? `${ctx.user.name} aprobó la fase. ¡Ya puedes continuar!`
              : `${ctx.user.name} no aprobó esta fase aún.${body.note ? ` Nota: ${body.note}` : ''}`,
          payload: {
            sessionId,
            goalId,
            itemId: body.itemId,
            liveDecision: body.decision,
            note: body.note ?? null,
          },
        });
      }

      emitLiveSessionUpdate(db, eventBus, {
        workspaceId: wid,
        workspaceType: ctx.workspace.type,
        participantUserId: updated.participantUserId,
        sessionId,
        goalId,
        status: 'RUNNING',
        title: 'Evaluación en vivo actualizada',
        body: `${ctx.user.name} marcó "${targetItem.title}" como ${body.decision}.`,
        payload: {
          itemId: body.itemId,
          liveDecision: body.decision,
          liveState: updated.nextLiveState,
        },
      });

      return { data: { sessionId, liveState: updated.nextLiveState } };
    },
  );

  app.post(
    '/api/v1/workspaces/:wid/goals/:goalId/time-quest/:sessionId/check-quiz',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request) => {
      const { wid, goalId, sessionId } = request.params as { wid: string; goalId: string; sessionId: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const member = ctx.member!;
      const body = checkTimeQuestQuizSchema.parse(request.body);

      const session = db
        .prepare(
          `SELECT status FROM time_quest_sessions
           WHERE id = ? AND goal_id = ? AND workspace_id = ? AND member_id = ?`,
        )
        .get(sessionId, goalId, wid, member.id) as { status: string } | undefined;

      if (!session) {
        throw new AppError(404, 'SESSION_NOT_FOUND', 'Time Quest session not found');
      }
      if (session.status !== 'RUNNING') {
        throw new AppError(409, 'SESSION_NOT_RUNNING', `Session already ended with status ${session.status}`);
      }

      const goal = db
        .prepare('SELECT quest_payload FROM goals WHERE id = ? AND workspace_id = ? AND type = ?')
        .get(goalId, wid, 'TIME_QUEST') as { quest_payload: string | null } | undefined;

      if (!goal?.quest_payload) {
        throw new AppError(404, 'GOAL_NOT_FOUND', 'Time Quest goal not found');
      }

      const questPayload = JSON.parse(goal.quest_payload) as QuestPayload;
      const item = questPayload.items.find((i) => i.id === body.itemId && i.kind === 'QUIZ');
      if (!item || !item.quizPayload) {
        throw new AppError(404, 'QUEST_QUIZ_NOT_FOUND', 'Quiz step not found in this Time Quest');
      }

      const evalResult = evaluateTimeQuestQuizItem(item, body.answersPayload);
      return { data: evalResult };
    },
  );

  app.post(
    '/api/v1/workspaces/:wid/goals/:goalId/time-quest/:sessionId/finish',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request, reply) => {
      const { wid, goalId, sessionId } = request.params as { wid: string; goalId: string; sessionId: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const member = ctx.member!;
      const body = finishTimeQuestSchema.parse(request.body);

      const goal = db
        .prepare('SELECT * FROM goals WHERE id = ? AND workspace_id = ?')
        .get(goalId, wid) as GoalRow | undefined;

      if (!goal || goal.type !== 'TIME_QUEST' || !goal.quest_payload) {
        throw new AppError(404, 'GOAL_NOT_FOUND', 'Time Quest goal not found');
      }

      const questPayload = JSON.parse(goal.quest_payload) as QuestPayload;
      const completedSet = new Set(body.completedItemIds);
      const missingItems = questPayload.items.filter((item) => !completedSet.has(item.id));
      if (missingItems.length > 0) {
        throw new AppError(400, 'QUEST_ITEMS_INCOMPLETE', 'All Time Quest items must be completed');
      }

      const subByItem = new Map(body.itemSubmissions.map((s) => [s.itemId, s]));
      const phaseNotes: string[] = [];
      let totalQuizSuggested = 0;
      let hasQuizPhase = false;

      for (const item of questPayload.items) {
        if (item.kind === 'EVIDENCE') {
          const itemSub = subByItem.get(item.id);
          if (!itemSub?.evidenceText?.trim()) {
            throw new AppError(
              400,
              'QUEST_EVIDENCE_REQUIRED',
              `Evidence is required for phase "${item.title}"`,
            );
          }
          phaseNotes.push(`${item.title}: ${itemSub.evidenceText.trim()}`);
        } else if (item.kind === 'QUIZ' && item.quizPayload) {
          hasQuizPhase = true;
          const itemSub = subByItem.get(item.id);
          if (!itemSub?.answersPayload?.length) {
            throw new AppError(
              400,
              'QUEST_ANSWERS_REQUIRED',
              `Quiz answers are required for phase "${item.title}"`,
            );
          }
          const evalRes = evaluateTimeQuestQuizItem(item, itemSub.answersPayload);
          if (!evalRes.passed) {
            throw new AppError(
              409,
              'QUEST_QUIZ_MIN_SCORE_NOT_MET',
              `Quiz "${item.title}" scored ${evalRes.percent}%, minimum required is ${evalRes.minPassPercent}%`,
              evalRes,
            );
          }
          totalQuizSuggested += evalRes.suggestedScore;
          phaseNotes.push(
            `${item.title}: ${evalRes.percent}% (${evalRes.suggestedScore}/${evalRes.maxScore} pts, mín ${evalRes.minPassPercent}%)`,
          );
        }
      }

      const requiredTimerSeconds = getRequiredTimerSeconds(questPayload);

      const result = withTransaction(db, () => {
        const session = db
          .prepare(
            `SELECT * FROM time_quest_sessions
             WHERE id = ? AND goal_id = ? AND workspace_id = ? AND member_id = ?`,
          )
          .get(sessionId, goalId, wid, member.id) as
          | { id: string; status: string; started_at: string; live_state: string | null }
          | undefined;

        if (!session) {
          throw new AppError(404, 'SESSION_NOT_FOUND', 'Time Quest session not found');
        }
        if (session.status !== 'RUNNING') {
          throw new AppError(409, 'SESSION_NOT_RUNNING', `Session already ended with status ${session.status}`);
        }

        const currentLive = parseLiveState(session.live_state, questPayload);
        for (const item of questPayload.items) {
          if (item.kind === 'LIVE_TEST' && currentLive.liveCheckStatus[item.id]?.status !== 'APPROVED') {
            throw new AppError(
              409,
              'LIVE_CHECK_NOT_APPROVED',
              `Live test "${item.title}" must be approved by the creator before finishing`,
            );
          }
        }

        const elapsedSeconds = Math.max(
          0,
          Math.floor((Date.now() - new Date(session.started_at).getTime()) / 1000),
        );
        if (elapsedSeconds < Math.max(0, requiredTimerSeconds - 1)) {
          throw new AppError(
            409,
            'TIMER_NOT_COMPLETED',
            `Required focus time (${requiredTimerSeconds}s) has not elapsed yet (${elapsedSeconds}s)`,
          );
        }

        const endedAt = new Date().toISOString();
        const finishedLiveState: TimeQuestLiveState = {
          ...currentLive,
          completedItemIds: body.completedItemIds,
          activeTimerItemId: null,
          activeTimerEndsAt: null,
          updatedAt: endedAt,
        };
        db.prepare(
          `UPDATE time_quest_sessions
           SET status = 'COMPLETED', ended_at = ?, elapsed_seconds = ?, items_state = ?, live_state = ?
           WHERE id = ?`,
        ).run(
          endedAt,
          elapsedSeconds,
          JSON.stringify({ completedItemIds: body.completedItemIds, itemSubmissions: body.itemSubmissions }),
          JSON.stringify(finishedLiveState),
          sessionId,
        );

        const summaryLines = [
          `Time Quest completado en ${elapsedSeconds}s (requerido: ${requiredTimerSeconds}s).`,
          `Fases: ${questPayload.items.map((i) => i.title).join(' -> ')}.`,
          phaseNotes.length > 0 ? `Resultados: ${phaseNotes.join(' | ')}.` : '',
          body.note ? `Nota: ${body.note}` : '',
        ]
          .filter(Boolean)
          .join(' ');

        const isAutoVerify = goal.auto_verify === 1;
        const nextStatus: 'APPROVED' | 'PENDING_REVIEW' = isAutoVerify ? 'APPROVED' : 'PENDING_REVIEW';
        const coinsAwarded = isAutoVerify ? goal.reward_coins : 0;

        const submissionId = newId();
        db.prepare(
          `INSERT INTO goal_submissions (
            id, goal_id, workspace_id, member_id, status, evidence_text, answers_payload,
            suggested_score, final_score, coins_awarded, review_note, reviewed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          submissionId,
          goalId,
          wid,
          member.id,
          nextStatus,
          summaryLines,
          body.itemSubmissions.length > 0 ? JSON.stringify(body.itemSubmissions) : null,
          hasQuizPhase ? totalQuizSuggested : null,
          isAutoVerify && hasQuizPhase ? totalQuizSuggested : null,
          coinsAwarded,
          isAutoVerify ? 'Corroboración automática aprobada' : null,
          isAutoVerify ? endedAt : null,
        );

        let balanceAfter: number | null = null;
        if (isAutoVerify) {
          const delta = applyCoinDelta(db, {
            workspaceId: wid,
            memberId: member.id,
            amount: coinsAwarded,
            type: 'GOAL_REWARD',
            referenceType: 'GOAL_SUBMISSION',
            referenceId: submissionId,
            description: `Corroboración automática Time Quest: ${goal.title}`,
            createdByMemberId: member.id,
          });
          balanceAfter = delta.balanceAfter;
        }

        return { submissionId, elapsedSeconds, status: nextStatus, coinsAwarded, balanceAfter };
      });

      if (result.status === 'PENDING_REVIEW') {
        notifySubmissionCreated(db, eventBus, ctx, goal, result.submissionId);
      } else if (eventBus) {
        eventBus.notifyUser(db, {
          userId: ctx.user.id,
          workspaceId: wid,
          type: 'COINS_RECEIVED',
          title: '¡Recibiste GoldyCoins!',
          body: `Ganaste +${result.coinsAwarded} GoldyCoins automáticamente por "${goal.title}".`,
          payload: { amount: result.coinsAwarded, balanceAfter: result.balanceAfter },
        });
      }

      emitLiveSessionUpdate(db, eventBus, {
        workspaceId: wid,
        workspaceType: ctx.workspace.type,
        participantUserId: ctx.user.id,
        sessionId,
        goalId,
        status: 'COMPLETED',
        title: 'Time Quest completado',
        body: `${ctx.user.name} completó "${goal.title}".`,
      });

      return reply.status(201).send({
        data: {
          sessionId,
          submissionId: result.submissionId,
          status: result.status,
          elapsedSeconds: result.elapsedSeconds,
          coinsAwarded: result.coinsAwarded,
          balanceAfter: result.balanceAfter,
        },
      });
    },
  );

  app.post(
    '/api/v1/workspaces/:wid/goals/:goalId/time-quest/:sessionId/abort',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request) => {
      const { wid, goalId, sessionId } = request.params as { wid: string; goalId: string; sessionId: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const member = ctx.member!;
      const body = abortTimeQuestSchema.parse(request.body ?? {});

      const session = db
        .prepare(
          `SELECT id, status, started_at, live_state FROM time_quest_sessions
           WHERE id = ? AND goal_id = ? AND workspace_id = ? AND member_id = ?`,
        )
        .get(sessionId, goalId, wid, member.id) as
        | { id: string; status: string; started_at: string; live_state: string | null }
        | undefined;

      if (!session) {
        throw new AppError(404, 'SESSION_NOT_FOUND', 'Time Quest session not found');
      }
      if (session.status !== 'RUNNING') {
        return { data: { sessionId, status: session.status } };
      }

      const elapsedSeconds = Math.max(
        0,
        Math.floor((Date.now() - new Date(session.started_at).getTime()) / 1000),
      );
      const endedAt = new Date().toISOString();
      const updatedLive = {
        ...parseLiveState(session.live_state),
        activeTimerItemId: null,
        activeTimerEndsAt: null,
        updatedAt: endedAt,
      };
      db.prepare(
        `UPDATE time_quest_sessions
         SET status = ?, ended_at = ?, elapsed_seconds = ?, fail_reason = ?, live_state = ?
         WHERE id = ?`,
      ).run(body.outcome, endedAt, elapsedSeconds, body.failReason ?? null, JSON.stringify(updatedLive), sessionId);

      emitLiveSessionUpdate(db, eventBus, {
        workspaceId: wid,
        workspaceType: ctx.workspace.type,
        participantUserId: ctx.user.id,
        sessionId,
        goalId,
        status: body.outcome,
        title: body.outcome === 'FAILED' ? 'Time Quest fallido' : 'Time Quest detenido',
        body: body.failReason || `${ctx.user.name} finalizó la sesión.`,
      });

      return {
        data: {
          sessionId,
          status: body.outcome,
          elapsedSeconds,
          failReason: body.failReason ?? null,
        },
      };
    },
  );

  app.get(
    '/api/v1/workspaces/:wid/submissions',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request) => {
      const { wid } = request.params as { wid: string };
      const ctx = loadWorkspaceContext(db, request, wid, { allowSuperAdmin: true });
      const query = request.query as { status?: string; goalId?: string };

      const conditions = ['s.workspace_id = ?'];
      const params: Array<string> = [wid];

      if (query.status) {
        conditions.push('s.status = ?');
        params.push(query.status);
      }
      if (query.goalId) {
        conditions.push('s.goal_id = ?');
        params.push(query.goalId);
      }
      if (ctx.workspace.type === 'INSTITUTION' && ctx.member?.role === 'STUDENT') {
        conditions.push('s.member_id = ?');
        params.push(ctx.member.id);
      }

      const rows = db
        .prepare(
          `SELECT
             s.*,
             g.title as goal_title, g.type as goal_type, g.reward_coins, g.created_by_member_id as goal_creator_id, g.quiz_payload,
             u.name as submitter_name, u.email as submitter_email
           FROM goal_submissions s
           JOIN goals g ON g.id = s.goal_id
           JOIN workspace_members wm ON wm.id = s.member_id
           JOIN users u ON u.id = wm.user_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY s.created_at DESC`,
        )
        .all(...params) as Array<{
        id: string;
        goal_id: string;
        workspace_id: string;
        member_id: string;
        status: string;
        evidence_text: string | null;
        answers_payload: string | null;
        suggested_score: number | null;
        final_score: number | null;
        coins_awarded: number;
        review_note: string | null;
        reviewed_by_member_id: string | null;
        reviewed_at: string | null;
        created_at: string;
        goal_title: string;
        goal_type: string;
        reward_coins: number;
        goal_creator_id: string;
        quiz_payload: string | null;
        submitter_name: string;
        submitter_email: string;
      }>;

      return {
        data: rows.map((s) => {
          const canReview =
            s.member_id !== ctx.member?.id &&
            (ctx.isSuperAdmin ||
              isInstitutionStaff(ctx.member) ||
              (ctx.workspace.type === 'COUPLE' && s.goal_creator_id === ctx.member?.id));

          const parsedQuiz = s.quiz_payload ? (JSON.parse(s.quiz_payload) as QuizPayload) : null;
          const parsedAnswers = s.answers_payload ? JSON.parse(s.answers_payload) : null;
          const evaluation =
            canReview && parsedQuiz && parsedAnswers ? evaluateQuizAnswers(parsedQuiz, parsedAnswers) : null;

          return {
            id: s.id,
            goalId: s.goal_id,
            goalTitle: s.goal_title,
            goalType: s.goal_type,
            rewardCoins: s.reward_coins,
            memberId: s.member_id,
            submitterName: s.submitter_name,
            submitterEmail: s.submitter_email,
            status: s.status,
            evidenceText: s.evidence_text,
            answersPayload: parsedAnswers,
            suggestedScore: s.suggested_score,
            finalScore: s.final_score,
            coinsAwarded: s.coins_awarded,
            reviewNote: s.review_note,
            reviewedAt: s.reviewed_at,
            createdAt: s.created_at,
            canReview,
            quizReview: canReview && parsedQuiz ? { quizPayload: parsedQuiz, evaluation } : null,
          };
        }),
      };
    },
  );

  app.post(
    '/api/v1/workspaces/:wid/submissions/:sid/review',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request) => {
      const { wid, sid } = request.params as { wid: string; sid: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const reviewer = ctx.member!;
      const body = reviewSubmissionSchema.parse(request.body);

      const result = withTransaction(db, () => {
        const sub = db
          .prepare(
            `SELECT s.*, g.title as goal_title, g.reward_coins, g.created_by_member_id as goal_creator_id
             FROM goal_submissions s
             JOIN goals g ON g.id = s.goal_id
             WHERE s.id = ? AND s.workspace_id = ?`,
          )
          .get(sid, wid) as
          | {
              id: string;
              goal_id: string;
              member_id: string;
              status: string;
              suggested_score: number | null;
              goal_title: string;
              reward_coins: number;
              goal_creator_id: string;
            }
          | undefined;

        if (!sub) {
          throw new AppError(404, 'SUBMISSION_NOT_FOUND', 'Submission not found');
        }
        if (sub.member_id === reviewer.id) {
          throw new AppError(403, 'CANNOT_REVIEW_OWN_SUBMISSION', 'You cannot review your own submission');
        }
        if (ctx.workspace.type === 'COUPLE') {
          if (sub.goal_creator_id !== reviewer.id) {
            throw new AppError(403, 'CANNOT_REVIEW_SUBMISSION', 'Only the goal creator can review this submission');
          }
        } else if (!isInstitutionStaff(reviewer)) {
          throw new AppError(403, 'FORBIDDEN', 'Only teachers or institution admins can review submissions');
        }

        const coinsAwarded = body.decision === 'APPROVED' ? sub.reward_coins : 0;
        const finalScore = body.finalScore ?? sub.suggested_score;

        const updateRes = db
          .prepare(
            `UPDATE goal_submissions
             SET status = ?, final_score = ?, coins_awarded = ?, review_note = ?,
                 reviewed_by_member_id = ?, reviewed_at = datetime('now')
             WHERE id = ? AND status = 'PENDING_REVIEW'`,
          )
          .run(body.decision, finalScore, coinsAwarded, body.reviewNote ?? null, reviewer.id, sid);

        if (updateRes.changes !== 1) {
          throw new AppError(409, 'SUBMISSION_ALREADY_REVIEWED', 'Submission has already been reviewed');
        }

        let balanceAfter: number | null = null;
        if (body.decision === 'APPROVED') {
          const delta = applyCoinDelta(db, {
            workspaceId: wid,
            memberId: sub.member_id,
            amount: coinsAwarded,
            type: 'GOAL_REWARD',
            referenceType: 'GOAL_SUBMISSION',
            referenceId: sid,
            description: `Objetivo aprobado: ${sub.goal_title}`,
            createdByMemberId: reviewer.id,
          });
          balanceAfter = delta.balanceAfter;
        }

        return {
          id: sid,
          status: body.decision,
          finalScore,
          coinsAwarded,
          balanceAfter,
          submitterMemberId: sub.member_id,
          goalTitle: sub.goal_title,
        };
      });

      if (eventBus) {
        const submitter = db
          .prepare('SELECT user_id FROM workspace_members WHERE id = ?')
          .get(result.submitterMemberId) as { user_id: string } | undefined;
        if (submitter) {
          eventBus.notifyUser(db, {
            userId: submitter.user_id,
            workspaceId: wid,
            type: 'SUBMISSION_REVIEWED',
            title: body.decision === 'APPROVED' ? '¡Meta aprobada!' : 'Entrega rechazada',
            body:
              body.decision === 'APPROVED'
                ? `Tu entrega de "${result.goalTitle}" fue aprobada.`
                : `Tu entrega de "${result.goalTitle}" fue rechazada.`,
            payload: { submissionId: sid, decision: body.decision },
          });
          if (body.decision === 'APPROVED' && result.coinsAwarded > 0) {
            eventBus.notifyUser(db, {
              userId: submitter.user_id,
              workspaceId: wid,
              type: 'COINS_RECEIVED',
              title: '¡Recibiste GoldyCoins!',
              body: `Ganaste +${result.coinsAwarded} GoldyCoins por "${result.goalTitle}".`,
              payload: { amount: result.coinsAwarded, balanceAfter: result.balanceAfter },
            });
          }
        }
      }

      return {
        data: {
          id: result.id,
          status: result.status,
          finalScore: result.finalScore,
          coinsAwarded: result.coinsAwarded,
          balanceAfter: result.balanceAfter,
        },
      };
    },
  );

  // Direct award for PARTICIPATION / events (or manual recognition)
  app.post(
    '/api/v1/workspaces/:wid/goals/:goalId/award',
    { preHandler: authenticate, schema: { tags: ['Goals'] } },
    async (request, reply) => {
      const { wid, goalId } = request.params as { wid: string; goalId: string };
      const ctx = loadWorkspaceContext(db, request, wid);
      const actor = ctx.member!;
      const body = awardGoalSchema.parse(request.body);

      const awarded = withTransaction(db, () => {
        const goal = db
          .prepare('SELECT * FROM goals WHERE id = ? AND workspace_id = ?')
          .get(goalId, wid) as GoalRow | undefined;

        if (!goal) {
          throw new AppError(404, 'GOAL_NOT_FOUND', 'Goal not found');
        }
        if (goal.status !== 'ACTIVE') {
          throw new AppError(409, 'GOAL_ARCHIVED', 'This goal is archived');
        }

        if (ctx.workspace.type === 'COUPLE') {
          if (goal.created_by_member_id !== actor.id) {
            throw new AppError(403, 'FORBIDDEN', 'Only the goal creator can award it');
          }
          if (body.memberIds.includes(actor.id)) {
            throw new AppError(403, 'CANNOT_AWARD_SELF', 'You cannot award GoldyCoins to yourself');
          }
        } else if (!isInstitutionStaff(actor)) {
          throw new AppError(403, 'FORBIDDEN', 'Only teachers or institution admins can award goals');
        }

        const results: Array<{ memberId: string; submissionId: string; balanceAfter: number }> = [];
        for (const targetMemberId of body.memberIds) {
          const target = db
            .prepare(`SELECT id, role, status FROM workspace_members WHERE id = ? AND workspace_id = ?`)
            .get(targetMemberId, wid) as { id: string; role: string; status: string } | undefined;

          if (!target || target.status !== 'ACTIVE') {
            throw new AppError(404, 'MEMBER_NOT_FOUND', `Active member ${targetMemberId} not found`);
          }
          if (ctx.workspace.type === 'INSTITUTION' && target.role !== 'STUDENT') {
            throw new AppError(400, 'STUDENTS_ONLY_AWARD', 'Participation awards in institutions target students');
          }
          if (goal.group_id) {
            const enrolled = db
              .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND member_id = ?')
              .get(goal.group_id, targetMemberId);
            if (!enrolled) {
              throw new AppError(409, 'NOT_ENROLLED_IN_GROUP', `Member ${targetMemberId} is not enrolled in this group`);
            }
          }

          if (goal.is_repeatable === 0) {
            const existing = db
              .prepare(
                `SELECT id FROM goal_submissions WHERE goal_id = ? AND member_id = ? AND status = 'APPROVED'`,
              )
              .get(goalId, targetMemberId);
            if (existing) {
              throw new AppError(409, 'GOAL_ALREADY_AWARDED', `Member ${targetMemberId} already received this goal`);
            }
          }

          const submissionId = newId();
          db.prepare(
            `INSERT INTO goal_submissions (
              id, goal_id, workspace_id, member_id, status, evidence_text,
              coins_awarded, review_note, reviewed_by_member_id, reviewed_at
            ) VALUES (?, ?, ?, ?, 'APPROVED', ?, ?, ?, ?, datetime('now'))`,
          ).run(
            submissionId,
            goalId,
            wid,
            targetMemberId,
            body.note ?? 'Participación registrada',
            goal.reward_coins,
            body.note ?? null,
            actor.id,
          );

          const delta = applyCoinDelta(db, {
            workspaceId: wid,
            memberId: targetMemberId,
            amount: goal.reward_coins,
            type: 'GOAL_REWARD',
            referenceType: 'GOAL_SUBMISSION',
            referenceId: submissionId,
            description: `Participación / premio directo: ${goal.title}`,
            createdByMemberId: actor.id,
          });

          results.push({ memberId: targetMemberId, submissionId, balanceAfter: delta.balanceAfter });
        }

        return { goalTitle: goal.title, rewardCoins: goal.reward_coins, results };
      });

      if (eventBus) {
        for (const item of awarded.results) {
          const target = db
            .prepare('SELECT user_id FROM workspace_members WHERE id = ?')
            .get(item.memberId) as { user_id: string } | undefined;
          if (target) {
            eventBus.notifyUser(db, {
              userId: target.user_id,
              workspaceId: wid,
              type: 'COINS_RECEIVED',
              title: '¡GoldyCoins por participación!',
              body: `Recibiste +${awarded.rewardCoins} GoldyCoins por "${awarded.goalTitle}".`,
              payload: { amount: awarded.rewardCoins, balanceAfter: item.balanceAfter },
            });
          }
        }
      }

      return reply.status(201).send({ data: awarded.results });
    },
  );
}
