import { interpret, ruleType } from './materials';

describe('ruleType: las reglas resuelven lo evidente', () => {
  it('un foro es un foro y un enlace es un enlace', () => {
    expect(
      ruleType({
        moduleType: 'forum',
        format: null,
        name: 'Foro de Novedades',
      }),
    ).toBe('Foro');
    expect(
      ruleType({
        moduleType: 'url',
        format: null,
        name: 'Enfermedades de la Piel',
      }),
    ).toBe('Enlace externo');
  });

  it('distingue tarea, taller y evaluación por el nombre', () => {
    expect(
      ruleType({ moduleType: 'assign', format: null, name: 'Parcial # 1' }),
    ).toBe('Evaluación');
    expect(
      ruleType({
        moduleType: 'assign',
        format: null,
        name: 'Taller - Viernes 27 de Marzo',
      }),
    ).toBe('Taller');
    expect(
      ruleType({ moduleType: 'assign', format: null, name: 'Informe ECG' }),
    ).toBe('Tarea');
  });

  it('un PowerPoint es una presentación; un PDF queda para la IA', () => {
    expect(
      ruleType({
        moduleType: 'resource',
        format: 'pptx',
        name: 'Sisitema Digestivo',
      }),
    ).toBe('Presentación');
    expect(
      ruleType({
        moduleType: 'resource',
        format: 'pdf',
        name: 'Interoperabilidad',
      }),
    ).toBeNull();
    expect(
      ruleType({ moduleType: 'resource', format: 'pdf', name: 'Programa' }),
    ).toBe('Programa del curso');
  });
});

describe('interpret: el estudiante escribe como habla', () => {
  it('saca el tipo, la unidad y deja el tema', () => {
    expect(
      interpret('presentaciones de la unidad 2 sobre sistema nervioso'),
    ).toEqual({
      text: 'sistema nervioso',
      type: 'Presentación',
      unit: 2,
    });
  });

  it('sin tipo ni unidad, todo es texto', () => {
    expect(interpret('Lavado de manos')).toEqual({
      text: 'lavado manos',
      type: undefined,
      unit: undefined,
    });
  });

  it('«parcial» es una evaluación', () => {
    expect(interpret('el parcial')).toEqual({
      text: '',
      type: 'Evaluación',
      unit: undefined,
    });
  });
});
