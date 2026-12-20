import React, { createContext, useContext } from 'react';
import type { Runtime } from './runtime';

const RuntimeCtx = createContext<Runtime | null>(null);

export function RuntimeProvider({ runtime, children }: { runtime: Runtime; children: React.ReactNode }) {
  return <RuntimeCtx.Provider value={runtime}>{children}</RuntimeCtx.Provider>;
}

export function useRuntime(): Runtime {
  const runtime = useContext(RuntimeCtx);
  if (!runtime) throw new Error('Runtime não iniciado');
  return runtime;
}
