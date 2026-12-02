import { parseModelAnswer } from '../../infrastructure/ai/bedrock-documents';
import {
  DocumentAnswerer,
  DocumentChatService,
  DocumentSearch,
  ModelAnswer,
  isIndex,
  NOT_FOUND,
  RetrievedChunk,
  renumber,
} from './document-chat';
import { locate, mergeRanges, sectionAt, titleOf } from './text-locator';

const DOC = `# Diabetes tipo 2

## 4. Diagnóstico
Se confirma con alguno de estos criterios:

- **Glucosa en ayunas** de 126 mg/dL o más.
- **HbA1c** de 6,5 % o más.

## 5. Metas de control
La HbA1c debe ser menor de 7 % en la mayoría de los adultos.
`;

describe('text-locator', () => {
  it('ubica un fragmento aunque los saltos de línea sean espacios', () => {
    const range = locate(DOC, 'Se confirma con alguno de estos criterios: - **Glucosa en ayunas** de 126 mg/dL o más.')!;
    expect(DOC.slice(range.start, range.end)).toBe(
      'Se confirma con alguno de estos criterios:\n\n- **Glucosa en ayunas** de 126 mg/dL o más.',
    );
  });

  it('ubica una cita que el modelo escribió sin las marcas de Markdown', () => {
    const range = locate(DOC, 'Glucosa en ayunas de 126 mg/dL o más')!;
    expect(DOC.slice(range.start, range.end)).toBe('Glucosa en ayunas** de 126 mg/dL o más');
  });

  it('ignora mayúsculas y guiones de lista', () => {
    expect(locate(DOC, 'GLUCOSA EN AYUNAS de 126 mg/dL o más. HbA1c de 6,5 % o más')).not.toBeNull();
  });

  it('devuelve null si la cita no está o es demasiado corta', () => {
    expect(locate(DOC, 'La presión arterial normal es menor de 120/80')).toBeNull();
    expect(locate(DOC, 'HbA')).toBeNull();
  });

  it('dice en qué sección cae una posición', () => {
    const range = locate(DOC, 'La HbA1c debe ser menor de 7 %')!;
    expect(sectionAt(DOC, range.start)).toBe('5. Metas de control');
    expect(sectionAt(DOC, DOC.indexOf('Glucosa'))).toBe('4. Diagnóstico');
  });

  it('si el subrayado empieza dentro de un encabezado, devuelve ese encabezado completo', () => {
    const range = locate(DOC, 'Metas de control La HbA1c debe ser menor de 7 %')!;
    expect(sectionAt(DOC, range.start)).toBe('5. Metas de control');
    expect(sectionAt(DOC, DOC.indexOf('Metas') + 2)).toBe('5. Metas de control');
  });

  it('une rangos que se tocan y toma el título del documento', () => {
    expect(mergeRanges([{ start: 10, end: 20 }, { start: 0, end: 5 }, { start: 18, end: 30 }])).toEqual([
      { start: 0, end: 5 },
      { start: 10, end: 30 },
    ]);
    expect(titleOf(DOC, 'x.md')).toBe('Diabetes tipo 2');
    expect(titleOf('sin encabezado', 'notas-clase.md')).toBe('notas-clase');
  });
});

describe('parseModelAnswer', () => {
  it('lee el JSON aunque venga dentro de un bloque de código', () => {
    const text = '```json\n{"found": true, "answer": "Menor de 7 % [1]", "evidence": [{"fragment": 1, "quote": "menor de 7 %"}]}\n```';
    expect(parseModelAnswer(text, 2)).toEqual({
      found: true,
      answer: 'Menor de 7 % [1]',
      evidence: [{ fragment: 1, quote: 'menor de 7 %' }],
    });
  });

  it('descarta citas de fragmentos que no existen y respuestas vacías', () => {
    const text = '{"found": true, "answer": "ok", "evidence": [{"fragment": 9, "quote": "x"}, {"fragment": 1, "quote": ""}]}';
    expect(parseModelAnswer(text, 2)?.evidence).toEqual([]);
    expect(parseModelAnswer('{"found": true, "answer": "", "evidence": []}', 2)?.found).toBe(false);
  });

  it('rescata la respuesta aunque el modelo cierre mal el JSON', () => {
    const text =
      '{"found": true, "answer": "Dato clave [1].", "evidence": [{"fragment": 1, "quote": "frase del fragmento uno"}]]}';
    expect(parseModelAnswer(text, 1)).toEqual({
      found: true,
      answer: 'Dato clave [1].',
      evidence: [{ fragment: 1, quote: 'frase del fragmento uno' }],
    });
  });

  it('rescata las citas que traen comillas sin escapar', () => {
    const text =
      '{"found": true, "answer": "Dato [1].", "evidence": [{"fragment": 1, "quote": "dice "de larga duración" y sigue"}]}';
    expect(parseModelAnswer(text, 1)?.evidence).toEqual([{ fragment: 1, quote: 'dice "de larga duración" y sigue' }]);
  });

  it('devuelve null si no hay JSON válido', () => {
    expect(parseModelAnswer('no sé', 2)).toBeNull();
    expect(parseModelAnswer('{ roto', 2)).toBeNull();
  });
});

describe('renumber', () => {
  const cites = new Map([
    [1, 2],
    [3, 1],
  ]);

  it('cambia el número del fragmento por el de la ubicación que ve el lector', () => {
    expect(renumber('Primero [1]. Después [3].', cites)).toBe('Primero [2]. Después [1].');
  });

  it('junta varias citas y quita las repetidas', () => {
    expect(renumber('Ambas cosas [1][3] y [1, 3].', cites)).toBe('Ambas cosas [2][1] y [2][1].');
  });

  it('quita las citas que no se pudieron ubicar', () => {
    expect(renumber('Esto sí [1] y esto no [9].', cites)).toBe('Esto sí [2] y esto no.');
  });
});

describe('DocumentChatService', () => {
  const chunk = (score: number, text: string, name = '02-diabetes-tipo-2.md'): RetrievedChunk => ({
    documentId: `s3://b/documentos/${name}`,
    fileName: name,
    text,
    score,
  });

  function service(chunks: RetrievedChunk[], verdict: ModelAnswer | null, minScore = 0.6) {
    const search: DocumentSearch = {
      retrieve: async () => chunks,
      load: async () => DOC,
    };
    const model: DocumentAnswerer = { answer: async () => verdict };
    return new DocumentChatService(search, model, minScore);
  }

  it('responde, dice dónde está la información y subraya la cita', async () => {
    const result = await service(
      [chunk(0.8, 'La HbA1c debe ser menor de 7 % en la mayoría de los adultos.')],
      {
        found: true,
        answer: 'Menor de 7 % [1]',
        evidence: [{ fragment: 1, quote: 'La HbA1c debe ser menor de 7 % en la mayoría de los adultos.' }],
      },
    ).ask('¿Meta de HbA1c?');

    expect(result.found).toBe(true);
    expect(result.generated).toBe(true);
    // El [1] del modelo pasa a ser el número de la ubicación que ve el lector.
    expect(result.answer).toBe('Menor de 7 % [1]');
    expect(result.locations).toEqual([
      {
        document: '02-diabetes-tipo-2.md',
        title: 'Diabetes tipo 2',
        section: '5. Metas de control',
        quote: 'La HbA1c debe ser menor de 7 % en la mayoría de los adultos.',
      },
    ]);
    const [doc] = result.documents;
    expect(doc.text).toBe(DOC);
    expect(doc.highlights).toHaveLength(1);
    expect(DOC.slice(doc.highlights[0].start, doc.highlights[0].end)).toBe(
      'La HbA1c debe ser menor de 7 % en la mayoría de los adultos.',
    );
  });

  it('si la cita del modelo no está en el documento, subraya el fragmento recuperado', async () => {
    const result = await service(
      [chunk(0.8, 'La HbA1c debe ser menor de 7 % en la mayoría de los adultos.')],
      { found: true, answer: 'Menor de 7 %', evidence: [{ fragment: 1, quote: 'frase inventada que no existe' }] },
    ).ask('¿Meta de HbA1c?');

    expect(result.found).toBe(true);
    expect(result.documents[0].highlights).toHaveLength(1);
  });

  it('sin modelo, señala dónde está lo encontrado con el fragmento tal cual', async () => {
    const result = await service([chunk(0.8, 'La HbA1c debe ser menor de 7 % en la mayoría de los adultos.')], null).ask('HbA1c');
    expect(result.found).toBe(true);
    expect(result.generated).toBe(false);
    expect(result.answer).toContain('5. Metas de control');
  });

  it('descarta los fragmentos del índice aunque sean los más cercanos', async () => {
    const index = 'Síntomas ........ 115\nDiagnóstico ........ 116\nFactores ........ 122';
    const real = 'La HbA1c debe ser menor de 7 % en la mayoría de los adultos.';
    expect(isIndex(index)).toBe(true);
    expect(isIndex(real)).toBe(false);

    const result = await service([chunk(0.9, index), chunk(0.7, real)], null).ask('HbA1c');
    expect(result.locations.map((l) => l.section)).toEqual(['5. Metas de control']);
    expect((await service([chunk(0.9, index)], null).ask('HbA1c')).found).toBe(false);
  });

  it('no encuentra nada si el modelo dice que no está o el puntaje es bajo', async () => {
    const chunks = [chunk(0.8, 'La HbA1c debe ser menor de 7 %')];
    const byModel = await service(chunks, { found: false, answer: '', evidence: [] }).ask('capital de Francia');
    const byScore = await service([chunk(0.51, 'La HbA1c debe ser menor de 7 %')], null).ask('capital de Francia');

    for (const result of [byModel, byScore]) {
      expect(result).toEqual({ found: false, answer: NOT_FOUND, generated: false, locations: [], documents: [] });
    }
  });
});
