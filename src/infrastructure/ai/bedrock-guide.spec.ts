import { readClassification } from './bedrock-classifier';
import { plainText } from './bedrock-guide';

describe('plainText', () => {
  it('quita las marcas de Markdown y conserva las citas', () => {
    expect(plainText('## Dengue\n**Se previene** así [1]:\n* Eliminar criaderos')).toBe(
      'Dengue\nSe previene así [1]:\n- Eliminar criaderos',
    );
  });
});

describe('readClassification', () => {
  const input = {
    courseName: 'Curso',
    elements: [{ cmid: 1, sectionName: 's', moduleType: 'resource' as const, format: null, name: 'n', ruleType: null }],
    themes: ['Dengue'],
    types: ['Lectura'],
  };
  const item = { cmid: 1, theme: 'Dengue', type: 'Lectura', unit: 1, keywords: ['dengue', 3], confidence: 0.9, reason: 'r' };

  it('descarta elementos que no son del aula y palabras clave que no son texto', () => {
    const output = readClassification({ units: [{ number: 1, name: 'Intro' }], items: [item, { ...item, cmid: 99 }] }, input);
    expect(output?.items).toEqual([{ ...item, keywords: ['dengue'] }]);
  });

  it('devuelve null si la respuesta no trae la forma esperada', () => {
    expect(readClassification({ items: [] }, input)).toBeNull();
    expect(readClassification(null, input)).toBeNull();
  });
});
