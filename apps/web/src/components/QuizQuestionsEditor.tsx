import type { QuizPayload, QuizQuestion } from '../types';

export type DraftQuestion = {
  id: string;
  kind: 'MULTIPLE_CHOICE' | 'TRUE_FALSE' | 'OPEN_TEXT';
  prompt: string;
  points: number;
  options: string[];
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
    options: ['', ''],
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
    options: q.kind === 'MULTIPLE_CHOICE' && q.options.length >= 2 ? [...q.options] : ['', ''],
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
        const cleaned: string[] = [];
        let mappedCorrectIndex = 0;
        q.options.forEach((rawOpt, rawIdx) => {
          const opt = rawOpt.trim();
          if (opt) {
            if (rawIdx === q.correctOptionIndex) {
              mappedCorrectIndex = cleaned.length;
            }
            cleaned.push(opt);
          }
        });
        return {
          id: q.id,
          kind: 'MULTIPLE_CHOICE',
          prompt: q.prompt,
          points: q.points,
          options: cleaned,
          correctOptionIndex: Math.min(mappedCorrectIndex, Math.max(0, cleaned.length - 1)),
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
  const updateQuestion = (idx: number, patch: Partial<DraftQuestion>) => {
    onChange(questions.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  };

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
                style={{ minHeight: '34px', padding: '0.25rem 0.65rem' }}
                onClick={() => onChange(questions.filter((_, i) => i !== idx))}
              >
                Quitar
              </button>
            ) : null}
          </div>

          <div className="row">
            <div className="field" style={{ flex: '2 1 200px' }}>
              <label htmlFor={`${idPrefix}-kind-${idx}`}>Formato</label>
              <select
                id={`${idPrefix}-kind-${idx}`}
                value={q.kind}
                onChange={(e) => updateQuestion(idx, { kind: e.target.value as DraftQuestion['kind'] })}
              >
                <option value="MULTIPLE_CHOICE">Opción múltiple</option>
                <option value="TRUE_FALSE">Verdadero / Falso</option>
                <option value="OPEN_TEXT">Respuesta abierta</option>
              </select>
            </div>

            <div className="field" style={{ flex: '1 1 100px' }}>
              <label htmlFor={`${idPrefix}-pts-${idx}`}>Puntos</label>
              <input
                id={`${idPrefix}-pts-${idx}`}
                type="number"
                min={1}
                max={1000}
                required
                value={q.points}
                onChange={(e) => updateQuestion(idx, { points: Number(e.target.value) || 1 })}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor={`${idPrefix}-prompt-${idx}`}>Enunciado</label>
            <input
              id={`${idPrefix}-prompt-${idx}`}
              required
              placeholder="Escribe la pregunta..."
              value={q.prompt}
              onChange={(e) => updateQuestion(idx, { prompt: e.target.value })}
            />
          </div>

          {q.kind === 'MULTIPLE_CHOICE' ? (
            <fieldset
              style={{
                border: '1px solid var(--md-outline-variant)',
                borderRadius: '14px',
                padding: '0.75rem',
                margin: 0,
              }}
            >
              <legend style={{ fontWeight: 700, fontSize: '0.88rem', padding: '0 0.35rem' }}>
                Opciones (marca el círculo de la respuesta correcta)
              </legend>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {q.options.map((opt, optIdx) => (
                  <div key={optIdx} className="row" style={{ flexWrap: 'nowrap' }}>
                    <input
                      type="radio"
                      name={`${idPrefix}-correct-${idx}`}
                      aria-label={`Marcar opción ${optIdx + 1} como correcta`}
                      checked={q.correctOptionIndex === optIdx}
                      onChange={() => updateQuestion(idx, { correctOptionIndex: optIdx })}
                      style={{ width: '20px', height: '20px', accentColor: 'var(--md-primary)', flexShrink: 0 }}
                    />
                    <input
                      type="text"
                      required
                      aria-label={`Texto de opción ${optIdx + 1}`}
                      placeholder={`Opción ${optIdx + 1}`}
                      value={opt}
                      onChange={(e) => {
                        const nextOptions = q.options.map((o, oi) => (oi === optIdx ? e.target.value : o));
                        updateQuestion(idx, { options: nextOptions });
                      }}
                    />
                    {q.options.length > 2 ? (
                      <button
                        type="button"
                        className="danger"
                        aria-label={`Quitar opción ${optIdx + 1}`}
                        style={{ minHeight: '42px', padding: '0.25rem 0.7rem', flexShrink: 0 }}
                        onClick={() => {
                          const nextOptions = q.options.filter((_, oi) => oi !== optIdx);
                          let nextCorrect = q.correctOptionIndex;
                          if (optIdx === q.correctOptionIndex) nextCorrect = 0;
                          else if (optIdx < q.correctOptionIndex) nextCorrect -= 1;
                          updateQuestion(idx, { options: nextOptions, correctOptionIndex: nextCorrect });
                        }}
                      >
                        ✕
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>

              {q.options.length < 10 ? (
                <button
                  type="button"
                  className="secondary"
                  style={{ marginTop: '0.6rem', minHeight: '38px' }}
                  onClick={() => updateQuestion(idx, { options: [...q.options, ''] })}
                >
                  + Agregar opción
                </button>
              ) : null}
            </fieldset>
          ) : null}

          {q.kind === 'TRUE_FALSE' ? (
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor={`${idPrefix}-tf-${idx}`}>Respuesta correcta</label>
              <select
                id={`${idPrefix}-tf-${idx}`}
                value={q.correctBoolean ? 'true' : 'false'}
                onChange={(e) => updateQuestion(idx, { correctBoolean: e.target.value === 'true' })}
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
                onChange={(e) => updateQuestion(idx, { expectedAnswer: e.target.value })}
              />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
