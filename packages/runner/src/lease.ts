import { dlopen, FFIType } from "bun:ffi";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";

const LOCK_EX = 2;
const LOCK_NB = 4;

let flocked: ((fd: number, operation: number) => number) | undefined;

const flock = (fd: number, operation: number): number => {
  flocked ??= (() => {
    const library = dlopen(process.platform === "darwin" ? "libc.dylib" : "libc.so.6", {
      flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    });
    return (descriptor: number, how: number) => library.symbols.flock(descriptor, how);
  })();
  return flocked(fd, operation);
};

export type Lease = {
  readonly fd: number;
  readonly release: () => void;
};

export const tryLease = (path: string): Lease | null => {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "a", 0o600);
  if (flock(fd, LOCK_EX | LOCK_NB) === 0) {
    let released = false;
    return {
      fd,
      release: () => {
        if (released) return;
        released = true;
        closeSync(fd);
      },
    };
  }
  closeSync(fd);
  return null;
};

export const takeLease = async (
  path: string,
  patienceMs = 30_000,
  pollMs = 50,
): Promise<(() => void) | null> => {
  const until = Date.now() + patienceMs;
  for (;;) {
    const held = tryLease(path);
    if (held !== null) return held.release;
    if (Date.now() >= until) return null;
    await Bun.sleep(pollMs);
  }
};
