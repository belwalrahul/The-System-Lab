/** mulberry32: small, fast and seedable, so a run can be repeated exactly. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const exponential = (r: () => number, mean: number) => -Math.log(1 - r()) * mean

/** Log-normal around a median: mostly close to it, with a realistic slow tail. */
export function jitter(r: () => number, median: number, spread = 0.3): number {
  const n = Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r())
  return median * Math.exp(spread * n)
}

/** Popularity-skewed keys: a few items get most of the reads. */
export function zipf(n: number, s: number): (r: () => number) => number {
  const cdf = new Float64Array(n)
  let sum = 0
  for (let i = 0; i < n; i++) cdf[i] = sum += 1 / Math.pow(i + 1, s)
  return (r) => {
    const x = r() * sum
    let lo = 0
    let hi = n - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (cdf[mid] < x) lo = mid + 1
      else hi = mid
    }
    return lo + 1
  }
}

export function percentile(sorted: ArrayLike<number>, p: number): number | null {
  if (!sorted.length) return null
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]
}
