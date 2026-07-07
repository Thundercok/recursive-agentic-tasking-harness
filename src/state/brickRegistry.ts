import type { ReactNode } from 'react';
import type { AdaptiveViewKind, ViewSpec } from '../types/viewSpec';
import type { ModuleRenderProps, UiModuleDefinition } from '../types/moduleContract';

export type BuiltinViewRenderer<TData = unknown> = (props: ModuleRenderProps<TData>) => ReactNode;

type RegistryListener = () => void;

export class BrickRegistry {
  private builtins = new Map<AdaptiveViewKind, BuiltinViewRenderer<any>>();
  private modules = new Map<string, UiModuleDefinition<any>>();
  private listeners = new Set<RegistryListener>();

  registerBuiltin<TData>(kind: AdaptiveViewKind, renderer: BuiltinViewRenderer<TData>): void {
    this.builtins.set(kind, renderer as BuiltinViewRenderer<any>);
    this.emit();
  }

  getBuiltin(kind: AdaptiveViewKind): BuiltinViewRenderer<any> | undefined {
    return this.builtins.get(kind);
  }

  registerModule<TData = Record<string, unknown>>(definition: UiModuleDefinition<TData>): void {
    if (!definition.id || !definition.id.trim()) {
      throw new Error('UI module id is required.');
    }
    this.modules.set(definition.id, definition as UiModuleDefinition<any>);
    this.emit();
  }

  unregisterModule(id: string): boolean {
    const deleted = this.modules.delete(id);
    if (deleted) this.emit();
    return deleted;
  }

  getModule(id: string): UiModuleDefinition<any> | undefined {
    return this.modules.get(id);
  }

  listModules(): UiModuleDefinition<any>[] {
    return Array.from(this.modules.values());
  }

  resolveRenderer(spec: ViewSpec): BuiltinViewRenderer<any> | undefined {
    if (spec.kind === 'external_module' && spec.moduleId) {
      const mod = this.modules.get(spec.moduleId);
      if (mod) return mod.render;
    }
    if (spec.moduleId) {
      const mod = this.modules.get(spec.moduleId);
      if (mod) return mod.render;
    }
    return this.builtins.get(spec.kind);
  }

  subscribe(listener: RegistryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const brickRegistry = new BrickRegistry();

export function registerModule<TData = Record<string, unknown>>(definition: UiModuleDefinition<TData>): void {
  brickRegistry.registerModule(definition);
}

export function unregisterModule(id: string): boolean {
  return brickRegistry.unregisterModule(id);
}
