import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ToolModulesManager } from '../tools/ToolModulesManager.tsx';
import { DEFAULT_EXTERNAL_TOOLS } from '../tools/registry.ts';

