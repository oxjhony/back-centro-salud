import {
  GuideSource,
  LanguageModel,
  QuizQuestion,
  readQuiz,
  shuffleOptions,
  StudyGuideService,
} from './study-guide';

const option = (text: string, why = `Porque ${text}.`) => ({ text, why });

const question = (extra: Record<string, unknown> = {}) => ({
  question: '¿Qué es la vigilancia comunitaria?',
  options: [option('A'), option('B'), option('C'), option('D')],
  correct: 1,
  source: 1,
  ...extra,
});

describe('readQuiz', () => {
  it('conserva una pregunta bien formada', () => {
    const [q] = readQuiz({ questions: [question()] }, 2);
    expect(q.question).toBe('¿Qué es la vigilancia comunitaria?');
    expect(q.options).toHaveLength(4);
    expect(q.correct).toBe(1);
    expect(q.source).toBe(1);
  });

  it('descarta las preguntas que no sirven y deja las demás', () => {
    const quiz = readQuiz(
      {
        questions: [
          question({ correct: 4 }), // la correcta no existe
          question({ options: [option('A'), option('A'), option('C'), option('D')] }), // opciones repetidas
          question({ options: [option('A'), option('B')] }), // pocas opciones
          question({ options: [option('A'), option('B'), option('C'), { text: 'D', why: '' }] }), // sin explicación
          question({ question: '   ' }), // sin enunciado
          question({ correct: 'B' }), // la posición no es un número
          question({ question: '¿La buena?' }),
        ],
      },
      2,
    );
    expect(quiz.map((q) => q.question)).toEqual(['¿La buena?']);
  });

  it('no deja más de tres preguntas y anula una fuente que no existe', () => {
    const quiz = readQuiz({ questions: [question(), question(), question(), question()] }, 1);
    expect(quiz).toHaveLength(3);
    expect(readQuiz({ questions: [question({ source: 9 })] }, 2)[0].source).toBeNull();
  });

  it('devuelve una lista vacía si la respuesta no trae la forma esperada', () => {
    expect(readQuiz(null, 2)).toEqual([]);
    expect(readQuiz({ questions: 'nada' }, 2)).toEqual([]);
    expect(readQuiz({}, 2)).toEqual([]);
  });

  it('quita las marcas de Markdown y los espacios sobrantes', () => {
    const [q] = readQuiz({ questions: [question({ question: '  ¿Qué es **vigilancia**   comunitaria?  ' })] }, 1);
    expect(q.question).toBe('¿Qué es vigilancia comunitaria?');
  });
});

describe('shuffleOptions', () => {
  const base: QuizQuestion = {
    question: 'P',
    options: [option('A'), option('B'), option('C'), option('D')],
    correct: 1,
    source: null,
  };

  it('mueve la opción correcta sin perderla', () => {
    for (const random of [() => 0, () => 0.5, () => 0.99]) {
      const shuffled = shuffleOptions(base, random);
      expect(shuffled.options.map((o) => o.text).sort()).toEqual(['A', 'B', 'C', 'D']);
      expect(shuffled.options[shuffled.correct].text).toBe('B');
    }
  });

  it('cambia el orden cuando el azar lo pide', () => {
    expect(shuffleOptions(base, () => 0).options.map((o) => o.text)).not.toEqual(['A', 'B', 'C', 'D']);
  });
});

describe('StudyGuideService en el modo «Ponme a prueba»', () => {
  const source: GuideSource = { type: 'resources', id: '1', title: 'Guía', excerpt: 'Texto del material.' };
  const material = (list: GuideSource[]) => ({ find: async () => list });
  /** Modelo de prueba que cuenta cuántas veces se le pidió cada cosa. */
  const model = (quiz: QuizQuestion[] | null) => {
    const calls = { answer: 0, quiz: 0 };
    const lm: LanguageModel = {
      answer: async () => {
        calls.answer++;
        return 'respuesta';
      },
      quiz: async () => {
        calls.quiz++;
        return quiz;
      },
    };
    return { lm, calls };
  };
  const generated: QuizQuestion = { ...(question() as unknown as QuizQuestion), options: [option('A'), option('B'), option('C'), option('D')] };

  it('entrega preguntas para responder en pantalla y no un texto con las respuestas', async () => {
    const { lm, calls } = model([generated]);
    const result = await new StudyGuideService(material([source]), lm).ask('Dengue', 'quiz');
    expect(result.quiz).toHaveLength(1);
    expect(result.generated).toBe(true);
    expect(result.answer).toContain('Preparé una pregunta');
    expect(result.answer).not.toMatch(/Respuestas/);
    expect(calls.answer).toBe(0);
    const [q] = result.quiz!;
    expect(q.options[q.correct].text).toBe('B');
  });

  it('no inventa preguntas cuando no hay material', async () => {
    const { lm, calls } = model([generated]);
    const result = await new StudyGuideService(material([]), lm).ask('Tema inexistente', 'quiz');
    expect(result.quiz).toBeUndefined();
    expect(result.answer).toMatch(/No encontré/);
    expect(calls.quiz).toBe(0);
  });

  it('si el modelo no arma preguntas válidas, responde con el material y sin cuestionario', async () => {
    const result = await new StudyGuideService(material([source]), model(null).lm).ask('Dengue', 'quiz');
    expect(result.quiz).toBeUndefined();
    expect(result.generated).toBe(false);
    expect(result.answer).toContain('Guía');
  });

  it('los otros modos siguen usando la respuesta redactada', async () => {
    const { lm, calls } = model(null);
    const result = await new StudyGuideService(material([source]), lm).ask('Dengue', 'ask');
    expect(result.answer).toBe('respuesta');
    expect(result.quiz).toBeUndefined();
    expect(calls.quiz).toBe(0);
  });
});
