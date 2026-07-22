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

/** Neither engine is there: say how to get one, and why the local one failed. */
function noEngineMessage(feature: string, localReason: string): string {
  return (
    `${feature} needs a model and none is available. Add GEMINI_API_KEY to the server's .env and restart, ` +
    `or point RAT_AGENTP_PYTHON_BIN (and RAT_AGENTP_HOME) at an Agent-P install for local models. ` +
    `Local engine: ${localReason}.`
  );
}

export function registerAiRoutes(app: Express, deps: AiRoutesDeps): void {
  // 3. Streaming Multimodal Conversational Chat
  registerChatStreamRoute(app, deps);
}
