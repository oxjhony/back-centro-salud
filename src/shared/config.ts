import { config as loadDotenv } from 'dotenv';
import { resolve } from 'node:path';

loadDotenv({ quiet: true });

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  port: number;
  production: boolean;
  databaseUrl: string;
  frontendOrigins: string[];
  session: { secret: string; ttlSeconds: number };
  identity: { provider: 'local'; localPassword: string };
  moodle: { baseUrl: string; token: string; timeoutMs: number };
  /** Archivos de los recursos. En desarrollo, una carpeta local; en produccion, almacenamiento de objetos. */
  storage: { dir: string; maxUploadBytes: number };
  /** Modelo de lenguaje de la guia de estudio. Sin clave o sin URL, la guia responde con extractos. */
  ai: {
    endpoint: string;
    apiKey: string;
    model: string;
    reasoningEffort: 'minimal' | 'low' | 'medium' | 'high';
    timeoutMs: number;
  } | null;
  /** Chat con documentos (Amazon Bedrock). Sin RAG_KNOWLEDGE_BASE_ID, la funcion queda apagada. */
  rag: {
    region: string;
    profile: string;
    knowledgeBaseId: string;
    modelId: string;
    /** Puntaje minimo (0 a 1) para considerar que un fragmento se parece a la pregunta. */
    minScore: number;
    timeoutMs: number;
    /** Carpeta local con los documentos (RAG_LOCAL_DIR); se lee antes que S3. */
    localDir: string;
  } | null;
}

const EFFORTS = ['minimal', 'low', 'medium', 'high'] as const;

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`Falta la variable de entorno ${name}. Revisa el archivo .env (ver .env.example).`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const provider = env.IDENTITY_PROVIDER?.trim() || 'local';
  if (provider !== 'local') {
    throw new Error(`IDENTITY_PROVIDER="${provider}" no tiene adaptador. Disponible: local.`);
  }

  return {
    port: Number(env.PORT) || 3000,
    production: env.NODE_ENV === 'production',
    databaseUrl: required(env, 'DATABASE_URL'),
    frontendOrigins: (env.FRONTEND_ORIGIN || 'http://localhost:4200').split(',').map((o) => o.trim()),
    session: {
      secret: required(env, 'SESSION_SECRET'),
      ttlSeconds: (Number(env.SESSION_TTL_HOURS) || 8) * 3600,
    },
    identity: { provider, localPassword: env.LOCAL_IDENTITY_PASSWORD ?? '' },
    moodle: {
      baseUrl: (env.MOODLE_BASE_URL || 'http://127.0.0.1:8090').replace(/\/+$/, ''),
      token: env.MOODLE_WS_TOKEN ?? '',
      timeoutMs: Number(env.MOODLE_TIMEOUT_MS) || 5000,
    },
    storage: {
      dir: resolve(env.STORAGE_DIR?.trim() || 'storage'),
      maxUploadBytes: Math.floor((Number(env.RESOURCE_MAX_MB) || 20) * 1024 * 1024),
    },
    ai: loadAi(env),
    rag: loadRag(env),
  };
}

function loadAi(env: NodeJS.ProcessEnv): AppConfig['ai'] {
  const endpoint = env.OPENAI_API_BASE_URL?.trim();
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!endpoint || !apiKey) return null;

  const effort = env.OPENAI_REASONING_EFFORT?.trim() as (typeof EFFORTS)[number];
  return {
    endpoint,
    apiKey,
    model: env.OPENAI_MODEL?.trim() || 'gpt-5-mini',
    reasoningEffort: EFFORTS.includes(effort) ? effort : 'minimal',
    timeoutMs: Number(env.OPENAI_TIMEOUT_MS) || 30000,
  };
}

function loadRag(env: NodeJS.ProcessEnv): AppConfig['rag'] {
  const knowledgeBaseId = env.RAG_KNOWLEDGE_BASE_ID?.trim();
  if (!knowledgeBaseId) return null;

  return {
    region: env.RAG_AWS_REGION?.trim() || env.AWS_REGION?.trim() || 'us-east-2',
    profile: env.RAG_AWS_PROFILE?.trim() ?? '',
    knowledgeBaseId,
    modelId: env.RAG_MODEL_ID?.trim() || 'us.amazon.nova-lite-v1:0',
    minScore: Number(env.RAG_MIN_SCORE) || 0.6,
    timeoutMs: Number(env.RAG_TIMEOUT_MS) || 30000,
    localDir: resolve(env.RAG_LOCAL_DIR?.trim() || '../DOCUMENTOS_RAG'),
  };
}
