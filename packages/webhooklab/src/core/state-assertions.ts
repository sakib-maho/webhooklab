import type { AssertionCheck, AssertionDefinition, StateAdapter, StateReadContext } from "./types.js";

/** Define a typed assertion against an application-owned state adapter. */
export function expectState<TState>(adapter: string, run: (state: TState, check: AssertionCheck) => void | Promise<void>, options: { readonly timeoutMs?: number; readonly intervalMs?: number; readonly eventually?: { readonly timeoutMs: number; readonly intervalMs: number } } = {}): AssertionDefinition<never> {
  return Object.freeze({ kind: "state", name: `state:${adapter}`, adapter, run: run as (state: never, check: AssertionCheck) => void | Promise<void>, ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }), ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }), ...(options.eventually === undefined ? {} : { eventually: Object.freeze({ ...options.eventually }) }) });
}

/** Define a response status assertion for each delivery's final attempt. */
export function expectResponseStatus(expectedStatus: number, name = `response:status ${expectedStatus}`): AssertionDefinition {
  return Object.freeze({ kind: "response", name, expectedStatus });
}

export type { StateAdapter, StateReadContext };
