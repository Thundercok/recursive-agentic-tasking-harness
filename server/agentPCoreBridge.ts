import type { Express } from 'express';
import {
  buildAgentPCoreRunScript,
  createAgentPCoreExecutors,
  detectPythonRunner,
  hasAgentPCorePackage,
  parseAgentPCoreRunBody,
  sanitizeArgv,
  type PythonRunnerConfig,
} from './agentPCoreExecutors.ts';
import { registerAgentPCoreDiagnosticsRoutes } from './agentPCoreDiagnosticsRoutes.ts';
import { registerAgentPCoreExecutionRoutes } from './agentPCoreExecutionRoutes.ts';

export {
  buildAgentPCoreRunScript,
  createAgentPCoreExecutors,
  detectPythonRunner,
  hasAgentPCorePackage,
  parseAgentPCoreRunBody,
  sanitizeArgv,
  type PythonRunnerConfig,
};

export function registerAgentPCoreRoutes(
  app: Express,
  pythonRunner: PythonRunnerConfig | null,
  executors: ReturnType<typeof createAgentPCoreExecutors>
): void {
  registerAgentPCoreDiagnosticsRoutes(app, executors);
  registerAgentPCoreExecutionRoutes(app, pythonRunner, executors);
}
