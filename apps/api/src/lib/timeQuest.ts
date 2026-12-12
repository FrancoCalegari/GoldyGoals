import { z } from 'zod';

export const timeQuestItemSchema = z
  .object({
    id: z.string().min(1).max(64),
    title: z.string().trim().min(1).max(200),
    kind: z.enum(['CHECKLIST', 'TIMER']),
    durationSeconds: z.number().int().min(5).max(14_400).nullable().optional(),
  })
  .superRefine((item, ctx) => {
    if (item.kind === 'TIMER' && (!item.durationSeconds || item.durationSeconds < 5)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'TIMER items require durationSeconds >= 5',
        path: ['durationSeconds'],
      });
    }
  });

export const questPayloadSchema = z
  .object({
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

export type QuestPayload = z.infer<typeof questPayloadSchema>;

export function getRequiredTimerSeconds(payload: QuestPayload): number {
  return payload.items.reduce(
    (sum, item) => (item.kind === 'TIMER' ? sum + (item.durationSeconds ?? 0) : sum),
    0,
  );
}
