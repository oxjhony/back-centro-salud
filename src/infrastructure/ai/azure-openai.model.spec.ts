import { extractText } from './azure-openai.model';

describe('extractText', () => {
  it('une los bloques de texto de los mensajes y descarta el razonamiento', () => {
    const body = {
      output: [
        { type: 'reasoning', content: [] },
        {
          type: 'message',
          content: [
            { type: 'output_text', text: 'El dengue se previene [1].' },
          ],
        },
      ],
    };
    expect(extractText(body)).toBe('El dengue se previene [1].');
  });

  it('devuelve null si la respuesta no trae texto', () => {
    expect(
      extractText({ output: [{ type: 'reasoning', content: [] }] }),
    ).toBeNull();
    expect(extractText({})).toBeNull();
    expect(extractText(null)).toBeNull();
  });
});
