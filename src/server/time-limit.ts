import 'server-only';

import vm from 'node:vm';

const script = new vm.Script('work()');

/**
 * Runs `work`, which must not be asynchronous, and throws if it takes longer than `ms`. For work
 * whose cost depends on what users wrote: nobody else is served while it runs. This isn't a
 * sandbox; the work is our own code.
 */
export function withTimeLimit<T>(ms: number, work: () => T): T {
  let result!: { value: T };
  script.runInContext(vm.createContext({ work: () => void (result = { value: work() }) }), { timeout: ms });
  return result.value;
}
