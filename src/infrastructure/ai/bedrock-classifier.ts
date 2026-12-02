import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { Logger } from '@nestjs/common';
import { ClassifierInput, ClassifierOutput, MaterialClassifier } from '../../modules/materials/materials';
import { BedrockConnection, clientConfig } from './bedrock-documents';

const INSTRUCTIONS = `Eres bibliotecólogo de la Facultad de Ciencias para la Salud de la Universidad de Caldas.
Clasificas el material de un aula de Moodle para que los estudiantes lo encuentren por tema, tipo y unidad.

Recibes cada elemento con su nombre, la sección de Moodle donde está, el tipo de actividad y el formato del archivo.
Las secciones del aula están desordenadas y mal nombradas («Topic 3», «INGENIERÍA TEMA 11» antes de «TEMA 6»):
no copies su numeración.

Tareas:
1. Organiza el curso en 4 o 5 unidades temáticas, en orden pedagógico, con nombres cortos y claros.
   La unidad 1 es la introducción del curso. Cada unidad reúne temas afines: por ejemplo, todos los
   sistemas del cuerpo humano van juntos en una sola unidad de anatomía y fisiología. Ninguna unidad
   tiene un solo elemento.
2. Para cada elemento elige:
   - theme: el tema MÁS ESPECÍFICO de la lista, exactamente como está escrito. «Sistema Nervioso» va en
     «Sistema nervioso», no en «Anatomía y fisiología»; ese tema general es solo para material que cubre
     varios sistemas. Usa «General del curso» solo para foros, el programa o evaluaciones de todo el curso.
   - type: un tipo de material de la lista dada. Si el elemento trae «tipo por regla», usa ese.
   - unit: el número de la unidad a la que pertenece.
   - keywords: de 2 a 5 palabras clave en minúsculas que un estudiante usaría para buscarlo, con sinónimos
     o siglas útiles (por ejemplo «ecg», «electrocardiograma»). Corrige errores de escritura del nombre.
   - confidence: de 0 a 1. Alta (0.9 o más) si el nombre dice claramente el tema. Baja (0.4 a 0.7) si el
     nombre no lo dice y lo deduces por la sección o por los elementos vecinos, como «Taller - Viernes 27 de Marzo».
   - reason: una frase corta, en español, que explique la decisión.
3. Solo ves los nombres, no el contenido de los archivos: no inventes detalles del contenido.`;

const TOOL = 'guardar_clasificacion';
/** Clasificar un aula entera toma más que una respuesta de la guía. */
const TIMEOUT_MS = 120_000;

/**
 * Clasifica el material con un modelo de Bedrock. La respuesta llega como llamada a una herramienta
 * con las listas de temas y tipos; aun así se valida, porque el modelo puede salirse del esquema.
 */
export class BedrockClassifier implements MaterialClassifier {
  private readonly logger = new Logger('BedrockClassifier');
  private readonly runtime: BedrockRuntimeClient;

  constructor(private readonly settings: BedrockConnection & { modelId: string }) {
    this.runtime = new BedrockRuntimeClient(
      clientConfig({ ...settings, timeoutMs: Math.max(settings.timeoutMs, TIMEOUT_MS) }),
    );
  }

  async classify(input: ClassifierInput): Promise<ClassifierOutput | null> {
    const elements = input.elements
      .map(
        (e) =>
          `- cmid ${e.cmid} | «${e.name}» | sección «${e.sectionName}» | actividad ${e.moduleType}` +
          (e.format ? ` | archivo ${e.format}` : '') +
          (e.ruleType ? ` | tipo por regla: ${e.ruleType}` : ''),
      )
      .join('\n');

    try {
      const response = await this.runtime.send(
        new ConverseCommand({
          modelId: this.settings.modelId,
          system: [{ text: INSTRUCTIONS }],
          messages: [
            {
              role: 'user',
              content: [
                {
                  text:
                    `Curso: ${input.courseName}\n\nTemas permitidos:\n${input.themes.map((t) => `- ${t}`).join('\n')}\n\n` +
                    `Tipos permitidos: ${input.types.join(', ')}\n\n` +
                    `Elementos del aula (${input.elements.length}; clasifícalos todos):\n${elements}`,
                },
              ],
            },
          ],
          inferenceConfig: { maxTokens: 8000, temperature: 0 },
          toolConfig: {
            tools: [
              {
                toolSpec: {
                  name: TOOL,
                  description: 'Guarda las unidades del curso y la clasificación de cada elemento.',
                  inputSchema: { json: schema(input) },
                },
              },
            ],
            toolChoice: { tool: { name: TOOL } },
          },
        }),
      );
      const call = response.output?.message?.content?.find((part) => part.toolUse)?.toolUse;
      const output = call ? readClassification(call.input, input) : null;
      if (!output) this.logger.warn(`La clasificación no llegó en el formato esperado (${response.stopReason}).`);
      return output;
    } catch (error) {
      this.logger.warn(`Bedrock no respondió: ${(error as Error).name}.`);
      return null;
    }
  }
}

/** Deja solo lo que cumple el contrato: un elemento mal formado se descarta sin perder los demás. */
export function readClassification(raw: unknown, input: ClassifierInput): ClassifierOutput | null {
  const data = raw as { units?: unknown; items?: unknown } | null;
  if (!data || !Array.isArray(data.units) || !Array.isArray(data.items)) return null;

  const units = data.units
    .map((u) => ({ number: Number(u?.number), name: typeof u?.name === 'string' ? u.name.trim() : '' }))
    .filter((u) => Number.isInteger(u.number) && u.name);

  const known = new Set(input.elements.map((e) => e.cmid));
  const items = data.items
    .map((item) => ({
      cmid: Number(item?.cmid),
      theme: String(item?.theme ?? ''),
      type: String(item?.type ?? ''),
      unit: Number(item?.unit),
      keywords: (Array.isArray(item?.keywords) ? item.keywords : []).filter(
        (k: unknown): k is string => typeof k === 'string',
      ) as string[],
      confidence: Number(item?.confidence) || 0,
      reason: typeof item?.reason === 'string' ? item.reason : '',
    }))
    .filter((item) => known.has(item.cmid));

  return items.length > 0 ? { units, items } : null;
}

function schema(input: ClassifierInput) {
  return {
    type: 'object',
    required: ['units', 'items'],
    properties: {
      units: {
        type: 'array',
        items: {
          type: 'object',
          required: ['number', 'name'],
          properties: { number: { type: 'integer' }, name: { type: 'string' } },
        },
      },
      items: {
        type: 'array',
        items: {
          type: 'object',
          required: ['cmid', 'theme', 'type', 'unit', 'keywords', 'confidence', 'reason'],
          properties: {
            cmid: { type: 'integer' },
            theme: { type: 'string', enum: input.themes },
            type: { type: 'string', enum: [...input.types] },
            unit: { type: 'integer' },
            keywords: { type: 'array', items: { type: 'string' } },
            confidence: { type: 'number' },
            reason: { type: 'string' },
          },
        },
      },
    },
  };
}
