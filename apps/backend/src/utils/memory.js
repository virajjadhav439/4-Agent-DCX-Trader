export class RingBuffer {
  constructor(maxSize = 200) {
    this.maxSize = maxSize;
    this.items = [];
  }
  push(item) {
    this.items.push(item);
    if (this.items.length > this.maxSize) {
      this.items.splice(0, this.items.length - this.maxSize);
    }
  }
  toArray() {
    return [...this.items];
  }
  paginate(page = 1, limit = 15) {
    const p = Math.max(1, Number(page) || 1);
    const l = Math.min(50, Math.max(1, Number(limit) || 15));
    const rev = [...this.items].reverse();
    const start = (p - 1) * l;
    return {
      page: p,
      limit: l,
      total: rev.length,
      items: rev.slice(start, start + l)
    };
  }
  clear() {
    this.items.length = 0;
  }
}

export class BoundedSeenSet {
  constructor(maxSize = 500, ttlMs = 6 * 60 * 60 * 1000) {
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
    this.map = new Map();
  }
  has(id) {
    const ts = this.map.get(id);
    if (!ts) return false;
    if (Date.now() - ts > this.ttlMs) {
      this.map.delete(id);
      return false;
    }
    return true;
  }
  add(id) {
    this.prune();
    this.map.set(id, Date.now());
  }
  prune() {
    const now = Date.now();
    for (const [k, ts] of this.map.entries()) {
      if (now - ts > this.ttlMs) this.map.delete(k);
    }
    while (this.map.size > this.maxSize) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
  }
  clear() {
    this.map.clear();
  }
}

export function createMemoryWatchdog({ maxHeapMb, maxRssMb, onPressure, log }) {
  return setInterval(() => {
    const mem = process.memoryUsage();
    const heapMb = Math.round(mem.heapUsed / 1048576);
    const rssMb = Math.round(mem.rss / 1048576);
    if (heapMb > maxHeapMb || rssMb > maxRssMb) {
      log("warn", `[watchdog] Memory pressure heap=${heapMb}MB rss=${rssMb}MB — pruning caches & pausing scans`);
      onPressure();
    }
  }, 30000).unref();
}
