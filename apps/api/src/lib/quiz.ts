import { z } from 'zod';

export const quizQuestionSchema = z.discriminatedUnion('kind', [
  z.object({
    id: z.string().min(1).max(64),
    kind: z.literal('MULTIPLE_CHOICE'),
    prompt: z.string().min(1).max(1000),
    points: z.number().int().positive().max(1000).default(1),
    options: z.array(z.string().min(1).max(300)).min(2).max(10),
    correctOptionIndex: z.number().int().min(0),
    explanation: z.string().max(1000).optional(),
  }),
  z.object({
    id: z.string().min(1).max(64),
    kind: z.literal('TRUE_FALSE'),
    prompt: z.string().min(1).max(1000),
    points: z.number().int().positive().max(1000).default(1),
    correctBoolean: z.boolean(),
    explanation: z.string().max(1000).optional(),
  }),
  z.object({
    id: z.string().min(1).max(64),
    kind: z.literal('OPEN_TEXT'),
    prompt: z.string().min(1).max(1000),
    points: z.number().int().positive().max(1000).default(1),
    expectedAnswer: z.string().max(2000).optional(),
    explanation: z.string().max(1000).optional(),
  }),
]);

export const quizPayloadSchema = z
  .object({
    passingScore: z.number().min(0).optional(),
    minPassPercent: z.number().min(0).max(100).optional(),
    sourceMeta: z
      .object({
        provider: z.enum(['MANUAL', 'AI', 'NOTEBOOK_LM']).default('MANUAL'),
        sourceRef: z.string().max(500).optional(),
      })
      .optional(),
    questions: z.array(quizQuestionSchema).min(1).max(50),
  })
  .superRefine((data, ctx) => {
    const seenIds = new Set<string>();
    data.questions.forEach((q, idx) => {
      if (seenIds.has(q.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate question id: ${q.id}`,
          path: ['questions', idx, 'id'],
        });
      }
      seenIds.add(q.id);
      if (q.kind === 'MULTIPLE_CHOICE' && q.correctOptionIndex >= q.options.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'correctOptionIndex out of range for options',
          path: ['questions', idx, 'correctOptionIndex'],
        });
      }
    });
  });

export type QuizPayload = z.infer<typeof quizPayloadSchema>;
export type QuizQuestion = z.infer<typeof quizQuestionSchema>;

export const quizAnswersSchema = z.array(
  z.object({
    questionId: z.string().min(1),
    selectedOptionIndex: z.number().int().min(0).optional(),
    selectedBoolean: z.boolean().optional(),
    textAnswer: z.string().max(4000).optional(),
  }),
);

export type QuizAnswers = z.infer<typeof quizAnswersSchema>;

export function sanitizeQuizForParticipant(payload: QuizPayload): unknown {
  return {
    passingScore: payload.passingScore ?? null,
    minPassPercent: payload.minPassPercent ?? null,
    sourceMeta: payload.sourceMeta ?? null,
    questions: payload.questions.map((q) => {
      if (q.kind === 'MULTIPLE_CHOICE') {
        return { id: q.id, kind: q.kind, prompt: q.prompt, points: q.points, options: q.options };
      }
      if (q.kind === 'TRUE_FALSE') {
        return { id: q.id, kind: q.kind, prompt: q.prompt, points: q.points };
      }
      return { id: q.id, kind: q.kind, prompt: q.prompt, points: q.points };
    }),
  };
}

export function evaluateQuizAnswers(
  payload: QuizPayload,
  answers: QuizAnswers,
): {
  suggestedScore: number;
  maxScore: number;
  breakdown: Array<{
    questionId: string;
    kind: QuizQuestion['kind'];
    pointsPossible: number;
    suggestedPoints: number | null;
    isExactMatch: boolean | null;
  }>;
} {
  const byId = new Map(answers.map((a) => [a.questionId, a]));
  let suggestedScore = 0;
  let maxScore = 0;

  const breakdown = payload.questions.map((q) => {
    maxScore += q.points;
    const answer = byId.get(q.id);
    if (q.kind === 'MULTIPLE_CHOICE') {
      const matched = answer?.selectedOptionIndex === q.correctOptionIndex;
      const pts = matched ? q.points : 0;
      suggestedScore += pts;
      return {
        questionId: q.id,
        kind: q.kind,
        pointsPossible: q.points,
        suggestedPoints: pts,
        isExactMatch: matched,
      };
    }
    if (q.kind === 'TRUE_FALSE') {
      const matched = answer?.selectedBoolean === q.correctBoolean;
      const pts = matched ? q.points : 0;
      suggestedScore += pts;
      return {
        questionId: q.id,
        kind: q.kind,
        pointsPossible: q.points,
        suggestedPoints: pts,
        isExactMatch: matched,
      };
    }
    // OPEN_TEXT always requires human review; check exact normalized match only as hint if expectedAnswer was configured
    const expected = q.expectedAnswer?.trim().toLowerCase();
    const given = answer?.textAnswer?.trim().toLowerCase();
    const exactMatch = expected && given ? expected === given : null;
    if (exactMatch === true) {
      suggestedScore += q.points;
    }
    return {
      questionId: q.id,
      kind: q.kind,
      pointsPossible: q.points,
      suggestedPoints: exactMatch === true ? q.points : null,
      isExactMatch: exactMatch,
    };
  });

  return { suggestedScore, maxScore, breakdown };
}
