import { Type } from '@google/genai';
import type { Express } from 'express';
import { MODEL } from './env.ts';
import { formatApiError, getAiClient, getGeminiApiKey } from './gemini.ts';
import type { PythonRunnerConfig } from './ratCoreBridge.ts';
import { registerChatStreamRoute } from './chatStreamRoute.ts';
import {
  isStubModeEnabled,
} from './stubMode.ts';

export interface AiRoutesDeps {
  pythonRunner: PythonRunnerConfig | null;
  hasRatCore: boolean;
  runRatCorePython: <T = Record<string, unknown>>(
    script: string,
    stdinPayload?: unknown,
    timeoutMs?: number,
    signal?: AbortSignal
  ) => Promise<{ ok: true; data: T } | { ok: false; reason: string }>;
  /** Tests inject a fake Gemini client; production uses getAiClient(). */
  getAiClient?: () => Pick<ReturnType<typeof getAiClient>, 'models'>;
  /** Give up on a Gemini chat stream that sends nothing for this long (default 90 s). */
  streamIdleMs?: number;
}

const MAX_TRANSLATE_CHARS = 12000;
const MAX_ASK_QUERY_CHARS = 2000;

export function registerAiRoutes(app: Express, deps: AiRoutesDeps): void {
  // 3. Streaming Multimodal Conversational Chat
  registerChatStreamRoute(app, deps);
}
