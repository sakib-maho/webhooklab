import type { AssertionCheck, AssertionDefinition, StateAdapter, StateReadContext } from "./types.js";

/** Define a typed assertion against an application-owned state adapter. */
export function expectState<TState>(adapter: string, run: (state: TState, check: AssertionCheck) => void | Promise<void>, options: { readonly timeoutMs?: number; readonly intervalMs?: number } = {}): AssertionDefinition<never> {
  return Object.freeze({ kind: "state", name: `state:${adapter}`, adapter, run: run as (state: never, check: AssertionCheck) => void | Promise<void>, ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }), ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }) });
}

export type { StateAdapter, StateReadContext };
