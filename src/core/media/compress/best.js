export class Best {
  fit = null;
  smallest = null;

  constructor(target, original) {
    this.target = target;
    this.original = original;
  }

  offer(data, meta) {
    const candidate = { data, ...meta };
    if (data.length <= this.target) {
      this.fit = candidate;
      return true;
    }
    if (
      data.length < this.original &&
      (!this.smallest || data.length < this.smallest.data.length)
    ) {
      this.smallest = candidate;
    }
    return false;
  }

  get result() {
    if (this.fit) return { ...this.fit, ok: true };
    return this.smallest ? { ...this.smallest, ok: false } : null;
  }
}

// Levels run from best quality to worst. Finds the best level that fits.
export async function bestLevel(levels, attempt, best) {
  let low = 0;
  let high = levels.length - 1;
  if (!best.offer(...(await attempt(levels[high])))) return false;

  while (low < high) {
    const mid = (low + high) >> 1;
    if (best.offer(...(await attempt(levels[mid])))) high = mid;
    else low = mid + 1;
  }
  return true;
}
