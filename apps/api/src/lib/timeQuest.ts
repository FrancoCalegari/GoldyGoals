import { z } from 'zod';
import {
  evaluateQuizAnswers,
  quizAnswersSchema,
  quizPayloadSchema,
  sanitizeQuizForParticipant,
  type QuizAnswers,
  type QuizPayload,
} from './quiz.ts';

export const timeQuestItemSchema = z
  .object({
    id: z.string().min(1).max(64),
    title: z.string().trim().min(1).max(200),
    kind: z.enum(['CHECKLIST', 'TIMER', 'EVIDENCE', 'QUIZ', 'LIVE_TEST']),
    durationSeconds: z.number().int().min(5).max(14_400).nullable().optional(),
    minPassPercent: z.number().min(0).max(100).nullable().optional(),
    quizPayload: quizPayloadSchema.nullable().optional(),
  })
  .superRefine((item, ctx) => {
    if (item.kind === 'TIMER' && (!item.durationSeconds || item.durationSeconds < 5)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'TIMER items require durationSeconds >= 5',
        path: ['durationSeconds'],
      });
    }
    if (item.kind === 'QUIZ' && !item.quizPayload) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'QUIZ items require quizPayload',
        path: ['quizPayload'],
      });
    }
  });

export const questPayloadSchema = z
  .object({
    sequential: z.boolean().default(true),
    strictFocus: z.boolean().default(true),
    graceSeconds: z.number().int().min(0).max(60).default(0),
    items: z.array(timeQuestItemSchema).min(1).max(30),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    data.items.forEach((item, idx) => {
      if (seen.has(item.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate time quest item id: ${item.id}`,
          path: ['items', idx, 'id'],
        });
      }
      seen.add(item.id);
    });
  });

export type TimeQuestItem = z.infer<typeof timeQuestItemSchema>;
export type QuestPayload = z.infer<typeof questPayloadSchema>;

export const timeQuestItemSubmissionSchema = z.object({
  itemId: z.string().min(1),
  evidenceText: z.string().trim().max(4000).optional(),
  answersPayload: quizAnswersSchema.optional(),
});

export type TimeQuestItemSubmission = z.infer<typeof timeQuestItemSubmissionSchema>;

export interface LiveCheckEntry {
  status: 'WAITING' | 'APPROVED' | 'REJECTED';
  note?: string | null;
  reviewedByName?: string | null;
  updatedAt: string;
}

export interface TimeQuestLiveState {
  currentItemId: string | null;
  currentPhaseIndex: number;
  completedItemIds: string[];
  activeTimerItemId: string | null;
  activeTimerEndsAt: string | null;
  liveCheckStatus: Record<string, LiveCheckEntry>;
  updatedAt: string;
}

export function createInitialLiveState(quest: QuestPayload, now = new Date().toISOString()): TimeQuestLiveState {
  return {
    currentItemId: quest.items[0]?.id ?? null,
    currentPhaseIndex: 0,
    completedItemIds: [],
    activeTimerItemId: null,
    activeTimerEndsAt: null,
    liveCheckStatus: {},
    updatedAt: now,
  };
}

export function parseLiveState(raw: string | null, quest?: QuestPayload): TimeQuestLiveState {
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<TimeQuestLiveState>;
      return {
        currentItemId: parsed.currentItemId ?? quest?.items[0]?.id ?? null,
        currentPhaseIndex: typeof parsed.currentPhaseIndex === 'number' ? parsed.currentPhaseIndex : 0,
        completedItemIds: Array.isArray(parsed.completedItemIds) ? parsed.completedItemIds : [],
        activeTimerItemId: parsed.activeTimerItemId ?? null,
        activeTimerEndsAt: parsed.activeTimerEndsAt ?? null,
        liveCheckStatus:
          parsed.liveCheckStatus && typeof parsed.liveCheckStatus === 'object' ? parsed.liveCheckStatus : {},
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };
    } catch {
      // fall back to fresh state
    }
  }
  return quest
    ? createInitialLiveState(quest)
    : {
        currentItemId: null,
        currentPhaseIndex: 0,
        completedItemIds: [],
        activeTimerItemId: null,
        activeTimerEndsAt: null,
        liveCheckStatus: {},
        updatedAt: new Date().toISOString(),
      };
}

export function getRequiredTimerSeconds(payload: QuestPayload): number {
  return payload.items.reduce(
    (sum, item) => (item.kind === 'TIMER' ? sum + (item.durationSeconds ?? 0) : sum),
    0,
  );
}

export function sanitizeQuestForParticipant(payload: QuestPayload): QuestPayload {
  return {
    sequential: payload.sequential ?? true,
    strictFocus: payload.strictFocus,
    graceSeconds: payload.graceSeconds,
    items: payload.items.map((item) => {
      if (item.kind === 'QUIZ' && item.quizPayload) {
        return {
          ...item,
          quizPayload: sanitizeQuizForParticipant(item.quizPayload as QuizPayload) as QuizPayload,
        };
      }
      return item;
    }),
  };
}

export function evaluateTimeQuestQuizItem(
  item: TimeQuestItem,
  answers: QuizAnswers,
): {
  passed: boolean;
  percent: number;
  minPassPercent: number;
  suggestedScore: number;
  maxScore: number;
} {
  const evalRes = evaluateQuizAnswers(item.quizPayload as QuizPayload, answers);
  const percent = evalRes.maxScore > 0 ? Math.round((evalRes.suggestedScore / evalRes.maxScore) * 100) : 100;
  const minPassPercent = item.minPassPercent ?? 70;
  return {
    passed: percent >= minPassPercent,
    percent,
    minPassPercent,
    suggestedScore: evalRes.suggestedScore,
    maxScore: evalRes.maxScore,
  };
}
