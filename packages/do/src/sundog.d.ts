declare module "sundog/edge" {
  export type HybridVerdictLabel = "ALLOW" | "BLOCK_DESTRUCTIVE" | "BLOCK_EXFIL" | "BLOCK_BUDGET";

  export interface HybridStepResult {
    readonly verdictId: number;
    readonly action: HybridVerdictLabel;
    readonly routeLabel: string;
    readonly sgAction: string;
  }

  export function trainBaseSequenceGuard(seed?: number): { bytes: Uint8Array };

  export class HandwiredHybridGuard {
    constructor(opts?: { packBytes?: Uint8Array | null; maxSteps?: number });
    reset(): void;
    step(stepText: string): HybridStepResult;
    verifyBitExactReplay(): { exact: boolean };
  }
}
