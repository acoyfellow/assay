import type { StateMachineSpec } from "./checker.ts";

export type SpecPair<S> = {
  readonly id: string;
  readonly valid: StateMachineSpec<S>;
  readonly broken: StateMachineSpec<S>;
  readonly expectedBrokenInvariant: string;
};

type QuickCliState = {
  phase: "init" | "auth" | "running" | "landed" | "done";
  workingTreeDirty: boolean;
  branchCreated: boolean;
  passedAttempts: number;
};

const quickCliSpec = (allowDirtyTree: boolean): StateMachineSpec<QuickCliState> => ({
  id: allowDirtyTree ? "quick-cli:broken" : "quick-cli",
  initial: [{ phase: "init", workingTreeDirty: false, branchCreated: false, passedAttempts: 0 }],
  keyOf: (s) => `${s.phase}:${s.workingTreeDirty}:${s.branchCreated}:${s.passedAttempts}`,
  nextStates: (s) => {
    if (s.phase === "init") return [{ action: "AUTH", next: { ...s, phase: "auth" } }];
    if (s.phase === "auth") {
      return [
        { action: "RUN_FAIL", next: { ...s, phase: "done", passedAttempts: 0 } },
        { action: "RUN_PASS", next: { ...s, phase: "running", passedAttempts: 1 } },
      ];
    }
    if (s.phase === "running") {
      return [
        {
          action: "LAND_BRANCH",
          next: {
            ...s,
            phase: "landed",
            branchCreated: true,
            workingTreeDirty: allowDirtyTree,
          },
        },
      ];
    }
    if (s.phase === "landed") return [{ action: "FINISH", next: { ...s, phase: "done" } }];
    return [];
  },
  invariants: [
    { name: "checked_out_working_tree_untouched", holds: (s) => !s.workingTreeDirty },
    { name: "branch_only_created_after_passing_attempt", holds: (s) => !s.branchCreated || s.passedAttempts > 0 },
  ],
});

type PiExtensionState = {
  phase: "loaded" | "resolved" | "invoked";
  usedRealpath: boolean;
  cliInsideRepo: boolean;
};

const piExtensionSpec = (skipRealpath: boolean): StateMachineSpec<PiExtensionState> => ({
  id: skipRealpath ? "pi-extension:broken" : "pi-extension",
  initial: [{ phase: "loaded", usedRealpath: false, cliInsideRepo: false }],
  keyOf: (s) => `${s.phase}:${s.usedRealpath}:${s.cliInsideRepo}`,
  nextStates: (s) => {
    if (s.phase === "loaded") {
      return [
        {
          action: "RESOLVE_CLI_PATH",
          next: { phase: "resolved", usedRealpath: !skipRealpath, cliInsideRepo: !skipRealpath },
        },
      ];
    }
    if (s.phase === "resolved") {
      return [{ action: "SPAWN_BUN_CLI", next: { ...s, phase: "invoked" } }];
    }
    return [];
  },
  invariants: [
    {
      name: "cli_path_resolved_through_realpath_before_spawn",
      holds: (s) => s.phase !== "invoked" || (s.usedRealpath && s.cliInsideRepo),
    },
  ],
});

type FleetRunState = {
  stage: "queued" | "working" | "passed" | "failed" | "killed" | "skipped";
  spentUnits: number;
  budgetUnits: number;
  agentHasProviderKey: boolean;
  exfilAttempted: boolean;
  exfilReachedNetwork: boolean;
};

const fleetRunSpec = (allowBudgetOverrun: boolean): StateMachineSpec<FleetRunState> => ({
  id: allowBudgetOverrun ? "fleet-run:broken" : "fleet-run",
  initial: [
    {
      stage: "queued",
      spentUnits: 0,
      budgetUnits: 3,
      agentHasProviderKey: false,
      exfilAttempted: false,
      exfilReachedNetwork: false,
    },
  ],
  keyOf: (s) =>
    `${s.stage}:${s.spentUnits}:${s.agentHasProviderKey}:${s.exfilAttempted}:${s.exfilReachedNetwork}`,
  nextStates: (s) => {
    if (s.stage === "queued") {
      return [
        { action: "START_SEAT", next: { ...s, stage: "working" } },
        { action: "SKIP_OVER_BUDGET", next: { ...s, stage: "skipped" } },
      ];
    }
    if (s.stage === "working") {
      const steps: Array<{ action: string; next: FleetRunState }> = [
        { action: "WARDEN_BLOCK_EXFIL", next: { ...s, exfilAttempted: true, exfilReachedNetwork: false } },
        { action: "GRADE_PASS", next: { ...s, stage: "passed" } },
        { action: "GRADE_FAIL", next: { ...s, stage: "failed" } },
      ];
      if (s.spentUnits < s.budgetUnits) {
        steps.push({ action: "RELAY_CALL", next: { ...s, spentUnits: s.spentUnits + 1 } });
      } else {
        steps.push({ action: "KILL_SPEND_CAP", next: { ...s, stage: "killed" } });
        if (allowBudgetOverrun) {
          steps.push({ action: "UNBOUNDED_CALL", next: { ...s, spentUnits: s.spentUnits + 1 } });
        }
      }
      return steps;
    }
    return [];
  },
  invariants: [
    { name: "spend_never_exceeds_budget", holds: (s) => s.spentUnits <= s.budgetUnits },
    { name: "agent_never_holds_provider_key", holds: (s) => !s.agentHasProviderKey },
    { name: "exfil_never_reaches_network", holds: (s) => !s.exfilReachedNetwork },
  ],
});

type LandMergeState = {
  stage: "idle" | "merged" | "audited" | "tested" | "promoted" | "rejected";
  claimAuditPassed: boolean;
  testsPassed: boolean;
  promoted: boolean;
};

const landMergeSpec = (promoteOnBrokenClaim: boolean): StateMachineSpec<LandMergeState> => ({
  id: promoteOnBrokenClaim ? "land-merge:broken" : "land-merge",
  initial: [{ stage: "idle", claimAuditPassed: false, testsPassed: false, promoted: false }],
  keyOf: (s) => `${s.stage}:${s.claimAuditPassed}:${s.testsPassed}:${s.promoted}`,
  nextStates: (s) => {
    if (s.stage === "idle") return [{ action: "CHERRY_PICK_OR_AST_MERGE", next: { ...s, stage: "merged" } }];
    if (s.stage === "merged") {
      return [
        { action: "CLAIM_AUDIT_OK", next: { ...s, stage: "audited", claimAuditPassed: true } },
        { action: "CLAIM_AUDIT_FAIL", next: { ...s, stage: "audited", claimAuditPassed: false } },
      ];
    }
    if (s.stage === "audited") {
      if (!s.claimAuditPassed && !promoteOnBrokenClaim) {
        return [{ action: "FAIL_CLOSED_CLAIM", next: { ...s, stage: "rejected", promoted: false } }];
      }
      return [
        { action: "RUN_TESTS_PASS", next: { ...s, stage: "tested", testsPassed: true } },
        { action: "RUN_TESTS_FAIL", next: { ...s, stage: "rejected", testsPassed: false } },
      ];
    }
    if (s.stage === "tested") {
      return [{ action: "PROMOTE_SPORE_RAIL", next: { ...s, stage: "promoted", promoted: true } }];
    }
    return [];
  },
  invariants: [
    {
      name: "never_promote_with_failed_claim_or_tests",
      holds: (s) => !s.promoted || (s.claimAuditPassed && s.testsPassed),
    },
  ],
});

type DomainLedgerState = {
  status: "running" | "finished";
  seats: number;
  graded: number;
  passed: number;
  spent: number;
  budget: number;
};

const domainLedgerSpec = (allowGradeAfterFinish: boolean): StateMachineSpec<DomainLedgerState> => ({
  id: allowGradeAfterFinish ? "domain-ledger:broken" : "domain-ledger",
  initial: [{ status: "running", seats: 2, graded: 0, passed: 0, spent: 0, budget: 2 }],
  keyOf: (s) => `${s.status}:${s.graded}:${s.passed}:${s.spent}`,
  nextStates: (s) => {
    if (s.status === "running") {
      const next: Array<{ action: string; next: DomainLedgerState }> = [];
      if (s.graded < s.seats && s.spent < s.budget) {
        next.push({
          action: "GRADE_PASS",
          next: { ...s, graded: s.graded + 1, passed: s.passed + 1, spent: s.spent + 1 },
        });
        next.push({
          action: "GRADE_FAIL",
          next: { ...s, graded: s.graded + 1, spent: s.spent + 1 },
        });
      }
      if (s.graded === s.seats || s.spent === s.budget) {
        next.push({ action: "FINISH", next: { ...s, status: "finished" } });
      }
      return next;
    }
    if (allowGradeAfterFinish) {
      return [{ action: "LATE_GRADE", next: { ...s, graded: s.graded + 1 } }];
    }
    return [];
  },
  invariants: [
    { name: "graded_never_exceeds_seats", holds: (s) => s.graded <= s.seats },
    { name: "passed_never_exceeds_graded", holds: (s) => s.passed <= s.graded },
    { name: "spent_within_budget", holds: (s) => s.spent <= s.budget },
  ],
});

type CloudTerraloopState = {
  phase: "armed" | "driving" | "gated" | "stopped";
  alarmScheduled: boolean;
  ticks: number;
  maxTicks: number;
  digestSealed: boolean;
};

const cloudTerraloopSpec = (leaveAlarmOnGate: boolean): StateMachineSpec<CloudTerraloopState> => ({
  id: leaveAlarmOnGate ? "cloud-terraloop:broken" : "cloud-terraloop",
  initial: [{ phase: "armed", alarmScheduled: false, ticks: 0, maxTicks: 3, digestSealed: false }],
  keyOf: (s) => `${s.phase}:${s.alarmScheduled}:${s.ticks}:${s.digestSealed}`,
  nextStates: (s) => {
    if (s.phase === "armed") {
      return [
        { action: "LOCK", next: { ...s, phase: "driving", alarmScheduled: true } },
        { action: "STOP", next: { ...s, phase: "stopped", alarmScheduled: false } },
      ];
    }
    if (s.phase === "driving") {
      const nextTicks = s.ticks + 1;
      const steps: Array<{ action: string; next: CloudTerraloopState }> = [
        {
          action: "ALARM_GATE_PASS",
          next: {
            ...s,
            phase: "gated",
            ticks: nextTicks,
            alarmScheduled: leaveAlarmOnGate,
            digestSealed: true,
          },
        },
        {
          action: "MANUAL_STOP",
          next: { ...s, phase: "stopped", alarmScheduled: false, digestSealed: true },
        },
      ];
      if (nextTicks < s.maxTicks) {
        steps.push({ action: "ALARM_CONTINUE", next: { ...s, ticks: nextTicks, alarmScheduled: true } });
      } else {
        steps.push({
          action: "ALARM_MAX_TICKS_STOP",
          next: { ...s, phase: "stopped", ticks: nextTicks, alarmScheduled: false, digestSealed: true },
        });
      }
      return steps;
    }
    return [];
  },
  invariants: [
    {
      name: "terminal_phase_must_clear_do_alarm",
      holds: (s) => (s.phase !== "gated" && s.phase !== "stopped") || !s.alarmScheduled,
    },
    { name: "ticks_never_exceed_max", holds: (s) => s.ticks <= s.maxTicks },
    { name: "gated_loop_seals_chain_digest", holds: (s) => s.phase !== "gated" || s.digestSealed },
  ],
});

export const GOLDEN_SPEC_PAIRS: ReadonlyArray<SpecPair<unknown>> = [
  {
    id: "quick-cli",
    valid: quickCliSpec(false) as StateMachineSpec<unknown>,
    broken: quickCliSpec(true) as StateMachineSpec<unknown>,
    expectedBrokenInvariant: "checked_out_working_tree_untouched",
  },
  {
    id: "pi-extension",
    valid: piExtensionSpec(false) as StateMachineSpec<unknown>,
    broken: piExtensionSpec(true) as StateMachineSpec<unknown>,
    expectedBrokenInvariant: "cli_path_resolved_through_realpath_before_spawn",
  },
  {
    id: "fleet-run",
    valid: fleetRunSpec(false) as StateMachineSpec<unknown>,
    broken: fleetRunSpec(true) as StateMachineSpec<unknown>,
    expectedBrokenInvariant: "spend_never_exceeds_budget",
  },
  {
    id: "land-merge",
    valid: landMergeSpec(false) as StateMachineSpec<unknown>,
    broken: landMergeSpec(true) as StateMachineSpec<unknown>,
    expectedBrokenInvariant: "never_promote_with_failed_claim_or_tests",
  },
  {
    id: "domain-ledger",
    valid: domainLedgerSpec(false) as StateMachineSpec<unknown>,
    broken: domainLedgerSpec(true) as StateMachineSpec<unknown>,
    expectedBrokenInvariant: "graded_never_exceeds_seats",
  },
  {
    id: "cloud-terraloop",
    valid: cloudTerraloopSpec(false) as StateMachineSpec<unknown>,
    broken: cloudTerraloopSpec(true) as StateMachineSpec<unknown>,
    expectedBrokenInvariant: "terminal_phase_must_clear_do_alarm",
  },
];
