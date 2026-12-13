import type { QuizPayload, QuizQuestion } from '../types';

export type DraftQuestion = {
  id: string;
  kind: 'MULTIPLE_CHOICE' | 'TRUE_FALSE' | 'OPEN_TEXT';
  prompt: string;
  points: number;
  optionsText: string;
  correctOptionIndex: number;
  correctBoolean: boolean;
  expectedAnswer: string;
};

export function makeEmptyQuestion(idx: number): DraftQuestion {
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

export function fromQuizPayload(payload?: QuizPayload | null): DraftQuestion[] {
  if (!payload?.questions?.length) return [makeEmptyQuestion(1)];
  return payload.questions.map((q) => ({
    id: q.id,
    kind: q.kind,
    prompt: q.prompt,
    points: q.points,
    optionsText: q.kind === 'MULTIPLE_CHOICE' ? q.options.join('\n') : 'Opción A\nOpción B',
    correctOptionIndex: q.kind === 'MULTIPLE_CHOICE' ? (q.correctOptionIndex ?? 0) : 0,
    correctBoolean: q.kind === 'TRUE_FALSE' ? (q.correctBoolean ?? true) : true,
    expectedAnswer: q.kind === 'OPEN_TEXT' ? (q.expectedAnswer ?? '') : '',
  }));
}

export function toQuizPayload(questions: DraftQuestion[]): {
  sourceMeta: { provider: 'MANUAL' };
  questions: QuizQuestion[];
} {
  return {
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

interface QuizQuestionsEditorProps {
  idPrefix: string;
  questions: DraftQuestion[];
  onChange: (next: DraftQuestion[]) => void;
}

export function QuizQuestionsEditor({ idPrefix, questions, onChange }: QuizQuestionsEditorProps) {
  return (
    <div>
      <div className="between" style={{ marginBottom: '0.5rem' }}>
        <strong>Preguntas y respuestas correctas</strong>
        <button
          type="button"
          className="secondary"
          onClick={() => onChange([...questions, makeEmptyQuestion(questions.length + 1)])}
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
                onClick={() => onChange(questions.filter((_, i) => i !== idx))}
              >
                Quitar
              </button>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor={`${idPrefix}-kind-${idx}`}>Formato</label>
            <select
              id={`${idPrefix}-kind-${idx}`}
              value={q.kind}
              onChange={(e) => {
                const kind = e.target.value as DraftQuestion['kind'];
                onChange(questions.map((item, i) => (i === idx ? { ...item, kind } : item)));
              }}
            >
              <option value="MULTIPLE_CHOICE">Opción múltiple</option>
              <option value="TRUE_FALSE">Verdadero / Falso</option>
              <option value="OPEN_TEXT">Respuesta abierta</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor={`${idPrefix}-prompt-${idx}`}>Enunciado</label>
            <input
              id={`${idPrefix}-prompt-${idx}`}
              required
              value={q.prompt}
              onChange={(e) =>
                onChange(questions.map((item, i) => (i === idx ? { ...item, prompt: e.target.value } : item)))
              }
            />
          </div>

          {q.kind === 'MULTIPLE_CHOICE' ? (
            <>
              <div className="field">
                <label htmlFor={`${idPrefix}-opts-${idx}`}>Opciones (una por línea)</label>
                <textarea
                  id={`${idPrefix}-opts-${idx}`}
                  required
                  value={q.optionsText}
                  onChange={(e) =>
                    onChange(
                      questions.map((item, i) => (i === idx ? { ...item, optionsText: e.target.value } : item)),
                    )
                  }
                />
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label htmlFor={`${idPrefix}-correct-idx-${idx}`}>
                  Índice de respuesta correcta (0 = primera línea)
                </label>
                <input
                  id={`${idPrefix}-correct-idx-${idx}`}
                  type="number"
                  min={0}
                  value={q.correctOptionIndex}
                  onChange={(e) =>
                    onChange(
                      questions.map((item, i) =>
                        i === idx ? { ...item, correctOptionIndex: Number(e.target.value) } : item,
                      ),
                    )
                  }
                />
              </div>
            </>
          ) : null}

          {q.kind === 'TRUE_FALSE' ? (
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor={`${idPrefix}-tf-${idx}`}>Respuesta correcta</label>
              <select
                id={`${idPrefix}-tf-${idx}`}
                value={q.correctBoolean ? 'true' : 'false'}
                onChange={(e) =>
                  onChange(
                    questions.map((item, i) =>
                      i === idx ? { ...item, correctBoolean: e.target.value === 'true' } : item,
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
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor={`${idPrefix}-open-${idx}`}>Respuesta esperada de referencia</label>
              <input
                id={`${idPrefix}-open-${idx}`}
                value={q.expectedAnswer}
                onChange={(e) =>
                  onChange(
                    questions.map((item, i) => (i === idx ? { ...item, expectedAnswer: e.target.value } : item)),
                  )
                }
              />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
