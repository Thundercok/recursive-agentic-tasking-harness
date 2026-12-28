import type { Express } from 'express';
import {
  buildRatCoreRunScript,
  createRatCoreExecutors,
  detectPythonRunner,
  hasRatCorePackage,
  parseRatCoreRunBody,
  probePythonBridge,
  sanitizeArgv,
  type PythonBridgeProbe,
  type PythonRunnerConfig,
} from './ratCoreExecutors.ts';
import { registerNextActionRoutes } from './nextActionRoutes.ts';
import { registerRatCoreDiagnosticsRoutes } from './ratCoreDiagnosticsRoutes.ts';
import { registerRatCoreExecutionRoutes } from './ratCoreExecutionRoutes.ts';
import { registerRatCoreTreeRoutes } from './ratCoreTreeRoutes.ts';

export {
  buildRatCoreRunScript,
  createRatCoreExecutors,
  detectPythonRunner,
  hasRatCorePackage,
  parseRatCoreRunBody,
  probePythonBridge,
  sanitizeArgv,
  type PythonBridgeProbe,
  type PythonRunnerConfig,
};

export function registerRatCoreRoutes(
  app: Express,
  pythonRunner: PythonRunnerConfig | null,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  registerRatCoreDiagnosticsRoutes(app, executors);
  registerNextActionRoutes(app, executors);
  registerRatCoreExecutionRoutes(app, pythonRunner, executors);
  registerRatCoreTreeRoutes(app, pythonRunner, executors);
}
