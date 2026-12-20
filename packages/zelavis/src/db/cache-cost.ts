/** Per execution host. These observations influence cost only, never result identity. */
const MAX_GROUPS = 512;
const OBSERVATIONS = 24;
const BASELINES = 3;
const RETRY_AFTER = 128;
const RETRY_MS = 2_000;
const MAX_BACKOFF = 8;

type Choice = "share" | "sample" | "bypass" | "probe";

class Window {
  hits = 0;
  misses = 0;
  hitMs = 0;
  slowest = 0;
  sampling = 0;
  missMs = 0;
  direct: number[] = [];
  reuse = 0;
  skip = 0;
  until = 0;

  backoff = 0;
  probing = false;
  previousHit = 0;
  confirmations = 0;

  private median() {
    const sorted = this.direct.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)]!;
  }

  private defer(now: number) {
    this.backoff = Math.min(MAX_BACKOFF, this.backoff ? this.backoff * 2 : 1);
    this.until = now + RETRY_MS * this.backoff;
    this.skip = RETRY_AFTER * this.backoff;
  }

  // Consume a bypass only when no local hit or pending read can take precedence.
  bypass(now: number) {
    if (this.probing) return true;
    if (!this.skip || now >= this.until) return false;
    this.skip--;
    return true;
  }

  // Sample existing reads sparsely while bypassing. Refresh all three
  // observations immediately before a count-based probe.
  measureDirect() {
    return this.skip < BASELINES || this.skip % 16 === 0;
  }

  finishProbe(now: number, hitMs?: number) {
    this.probing = false;
    const previous = this.previousHit;
    this.previousHit = hitMs ?? 0;
    const confirmations = this.confirmations;
    this.confirmations = 0;
    if (hitMs !== undefined) {
      if (hitMs < this.median()) {
        this.backoff = this.skip = 0;
        return;
      }
      // A sharp improvement can be masked by waking up an idle connection.
      // Allow up to two warm checks, with only one outstanding at a time.
      if (confirmations < 2 && (confirmations > 0 || hitMs < previous * 0.65)) {
        this.confirmations = confirmations + 1;
        this.skip = 0;
        return;
      }
    }
    this.defer(now);
  }

  choose(now: number): Choice {
    if (this.bypass(now)) return "bypass";
    if (this.backoff) {
      this.probing = true;
      return "probe";
    }
    if (this.hits + this.misses >= OBSERVATIONS) {
      // A stream consisting entirely of hits would otherwise never learn how
      // cheap a database read has become. Sample real requests, never duplicate them.
      if (this.direct.length < BASELINES) {
        if (this.direct.length + this.sampling >= BASELINES) return "share";
        this.sampling++;
        return "sample";
      }
      const baseline = this.median();
      // A hit saves the local load. A miss still pays for that load and adds
      // lookup and publication costs. Require a small margin to change paths.
      // Avoid switching on a single cold TLS handshake or scheduler pause.
      const steady = this.hits >= 8 ? (this.hitMs - this.slowest) * this.hits / (this.hits - 1) : this.hitMs;
      const expensive = !this.hits || steady + this.missMs > this.hits * baseline * 1.05;
      if (expensive) this.previousHit = this.hits ? steady / this.hits : 0;
      this.hits = this.misses = this.slowest = this.hitMs = this.missMs = 0;
      // Amortize deliberate samples on consistently profitable, all-hit reads.
      // Real misses supply fresh measurements without any extra database work.
      if (expensive) {
        this.reuse = 0;
        this.defer(now);
        this.skip--;
        return "bypass";
      }
      if (++this.reuse >= 8) {
        this.reuse = 0;
        this.direct.length = 0;
      }
    }
    return "share";
  }

  hit(ms: number) {
    if (this.backoff || this.hits + this.misses >= OBSERVATIONS) return;
    this.hits++;
    this.hitMs += ms;
    this.slowest = Math.max(this.slowest, ms);
  }

  releaseSample() { this.sampling--; }

  database(ms: number, overhead?: number) {
    if (this.direct.length >= BASELINES) this.direct.shift();
    this.direct.push(ms);
    if (!this.backoff && overhead !== undefined && this.hits + this.misses < OBSERVATIONS) {
      this.misses++;
      this.missMs += overhead;
    }
  }
}

export function cacheCosts() {
  const groups = new Map<string, Window>();
  return (key: string) => {
    if (key.length > 1024) return undefined;
    const held = groups.get(key);
    if (held) {
      groups.delete(key);
      groups.set(key, held);
      return held;
    }
    if (groups.size >= MAX_GROUPS) groups.delete(groups.keys().next().value!);
    const window = new Window();
    groups.set(key, window);
    return window;
  };
}
