export type Transition<S> = {
  readonly action: string;
  readonly next: S;
};

export type Invariant<S> = {
  readonly name: string;
  readonly holds: (state: S) => boolean;
};

export type StateMachineSpec<S> = {
  readonly id: string;
  readonly initial: ReadonlyArray<S>;
  readonly keyOf: (state: S) => string;
  readonly nextStates: (state: S) => ReadonlyArray<Transition<S>>;
  readonly invariants: ReadonlyArray<Invariant<S>>;
  readonly maxStates?: number;
};

export type ModelCheckResult<S> =
  | { readonly ok: true; readonly id: string; readonly explored: number }
  | {
      readonly ok: false;
      readonly id: string;
      readonly explored: number;
      readonly violatedInvariant: string;
      readonly trace: ReadonlyArray<{ readonly action: string; readonly state: S }>;
    };

export const modelCheck = <S>(spec: StateMachineSpec<S>): ModelCheckResult<S> => {
  const limit = spec.maxStates ?? 5000;
  const visited = new Set<string>();
  const queue: Array<{ state: S; trace: Array<{ action: string; state: S }> }> = [];

  for (const init of spec.initial) {
    const key = spec.keyOf(init);
    if (!visited.has(key)) {
      visited.add(key);
      queue.push({ state: init, trace: [{ action: "INIT", state: init }] });
    }
  }

  let explored = 0;
  while (queue.length > 0 && explored < limit) {
    const current = queue.shift();
    if (!current) break;
    explored += 1;

    for (const inv of spec.invariants) {
      if (!inv.holds(current.state)) {
        return {
          ok: false,
          id: spec.id,
          explored,
          violatedInvariant: inv.name,
          trace: current.trace,
        };
      }
    }

    for (const step of spec.nextStates(current.state)) {
      const key = spec.keyOf(step.next);
      if (visited.has(key)) continue;
      visited.add(key);
      queue.push({
        state: step.next,
        trace: [...current.trace, { action: step.action, state: step.next }],
      });
    }
  }

  return { ok: true, id: spec.id, explored };
};
