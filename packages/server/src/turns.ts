import { QueryAborted } from "./result.js";

/** A request that waited too long for its turn (the API answers 503). */
export class TurnTimeout extends Error {}

/**
 * Turns for `size` at a time: the others wait, in order, at most `waitMs` (then a 503), and leave the line when their
 * request goes away.
 */
export class Turns {
  private busy = 0;
  private line: (() => void)[] = [];
  constructor(readonly size: number) {}

  get idle(): boolean {
    return this.busy === 0 && this.line.length === 0;
  }

  take(signal: AbortSignal | undefined, waitMs: number, busy: string): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(new QueryAborted());
    if (this.busy < this.size) {
      this.busy++;
      return Promise.resolve(this.done());
    }
    return new Promise((resolve, reject) => {
      const leave = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const i = this.line.indexOf(go);
        if (i >= 0) this.line.splice(i, 1);
      };
      const go = () => {
        leave();
        this.busy++;
        resolve(this.done());
      };
      const onAbort = () => {
        leave();
        reject(new QueryAborted());
      };
      // (Infinity: as long as it takes)
      const timer = Number.isFinite(waitMs)
        ? setTimeout(() => {
            leave();
            reject(new TurnTimeout(busy));
          }, waitMs)
        : undefined;
      signal?.addEventListener("abort", onAbort, { once: true });
      this.line.push(go);
    });
  }

  private done(): () => void {
    let given = false;
    return () => {
      if (given) return;
      given = true;
      this.busy--;
      this.line[0]?.();
    };
  }
}

