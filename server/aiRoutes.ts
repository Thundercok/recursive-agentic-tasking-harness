import type { Express } from 'express';
import type { getAiClient } from './gemini.ts';
import type { PythonRunnerConfig } from './ratCoreBridge.ts';
import { registerChatStreamRoute } from './chatStreamRoute.ts';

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

export function registerAiRoutes(app: Express, deps: AiRoutesDeps): void {
  // 3. Streaming Multimodal Conversational Chat
  registerChatStreamRoute(app, deps);
}
