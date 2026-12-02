import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { Logger } from '@nestjs/common';
import { GuideMode, GuideSource, LanguageModel } from '../../modules/study-guide/study-guide';
import { BedrockConnection, clientConfig } from './bedrock-documents';

const RULES = `Eres la guía de estudio del Centro Virtual de Salud Pública de la Universidad de Caldas (Colombia).
Ayudas a estudiantes de ciencias de la salud a entender el material publicado en el portal.

Reglas:
- Usa solo la información de las fuentes numeradas que recibes. No agregues datos de conocimiento general, ni como ejemplo ni como suposición: nada de «probablemente», «seguramente» o «suele ser».
- Si las fuentes no alcanzan para responder, di en una frase que el material publicado no lo explica, cuenta solo lo que sí dice y detente ahí. No afirmes que existe otro material que no recibiste.
- Cita las fuentes con su número entre corchetes, por ejemplo [1] o [2].
- Escribe en español de Colombia, con lenguaje claro y cercano, en texto plano: sin Markdown, sin asteriscos ni almohadillas.
- Separa las ideas en párrafos cortos. Para listas, empieza cada línea con un guion.
- Si no recibes fuentes: si el mensaje es un saludo, un agradecimiento o una duda sobre cómo usar la guía, responde con calidez y brevedad e invita a preguntar por un tema de salud pública del portal. Si es una pregunta de contenido, di que no encontraste ese tema en el material publicado y sugiere reformularlo; no la respondas con conocimiento general ni cites fuentes.`;

const TASKS: Record<GuideMode, string> = {
  ask: 'Responde la pregunta del estudiante en dos o tres párrafos cortos.',
  explain:
    'Explica el tema como lo haría un buen profesor: primero la idea central en palabras sencillas, luego por qué importa en salud pública y, si las fuentes lo permiten, un ejemplo aplicado a un territorio.',
  quiz: 'Prepara tres preguntas de repaso de opción múltiple sobre el tema, basadas solo en las fuentes. Cada pregunta tiene exactamente tres opciones, A, B y C, sin repetir letras, y una sola es correcta según las fuentes. Al final, en un bloque titulado «Respuestas», da la letra correcta de cada una con una frase que explique por qué y la fuente.',
};

const LABELS: Record<GuideSource['type'], string> = {
  resources: 'Recurso',
  initiatives: 'Iniciativa',
  courses: 'Curso',
};

/**
 * Redacta las respuestas de la guía de estudio con un modelo de Bedrock (API Converse).
 * Nunca lanza: ante cualquier falla devuelve null y la guía responde con los extractos.
 */
export class BedrockLanguageModel implements LanguageModel {
  private readonly logger = new Logger('BedrockGuide');
  private readonly runtime: BedrockRuntimeClient;

  constructor(private readonly settings: BedrockConnection & { modelId: string }) {
    this.runtime = new BedrockRuntimeClient(clientConfig(settings));
  }

  async answer(input: { question: string; mode: GuideMode; sources: GuideSource[] }): Promise<string | null> {
    const sources = input.sources
      .map((source, i) => `[${i + 1}] ${LABELS[source.type]}: «${source.title}»\n${source.excerpt}`)
      .join('\n\n');

    try {
      const response = await this.runtime.send(
        new ConverseCommand({
          modelId: this.settings.modelId,
          system: [{ text: `${RULES}\n\nTarea: ${TASKS[input.mode]}` }],
          messages: [
            {
              role: 'user',
              content: [
                {
                  text: `Fuentes:\n\n${sources || '(ninguna: no hay material publicado que coincida)'}\n\nMensaje del estudiante: ${input.question}`,
                },
              ],
            },
          ],
          // El tope de salida se fija siempre: sin él se reserva la cuota máxima del modelo.
          inferenceConfig: { maxTokens: 1200, temperature: 0 },
        }),
      );
      const text = response.output?.message?.content?.map((part) => part.text ?? '').join('') ?? '';
      return plainText(text) || null;
    } catch (error) {
      this.logger.warn(`Bedrock no respondió: ${(error as Error).name}.`);
      return null;
    }
  }
}

/** La guía se muestra como texto plano: se quitan las marcas de Markdown que el modelo deje escapar. */
export function plainText(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^([ \t]*)\*\s+/gm, '$1- ')
    .trim();
}
