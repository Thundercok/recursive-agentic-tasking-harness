import type { Express } from 'express';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';
import { registerRatAgentRoutes } from './ratAgentRoutes.ts';
import { registerRatDiagnosticsArchiveRoutes } from './ratDiagnosticsArchiveRoutes.ts';
import { registerRatDiagnosticsChatCliRoutes } from './ratDiagnosticsChatCliRoutes.ts';
import { registerRatDiagnosticsGraphRoutes } from './ratDiagnosticsGraphRoutes.ts';
import { registerRatDiagnosticsStatusRoutes } from './ratDiagnosticsStatusRoutes.ts';

export function registerRatCoreDiagnosticsRoutes(
  app: Express,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  registerRatDiagnosticsStatusRoutes(app, executors);
  registerRatDiagnosticsGraphRoutes(app, executors);
  registerRatDiagnosticsArchiveRoutes(app, executors);
  registerRatDiagnosticsChatCliRoutes(app, executors);
  registerRatAgentRoutes(app, executors);
}
