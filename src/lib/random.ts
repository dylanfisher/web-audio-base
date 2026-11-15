/**
 * @role The one seeded PRNG the app draws from: mulberry32, 32 bits of state, as a pure function
 *   of a seed. An offline render of the same session has to fingerprint the same twice, which
 *   `Math.random()` makes impossible.
 */

/**
 * A seeded generator of numbers in [0, 1). Uniform enough for a noise source and nothing else:
 * it is not cryptographic.
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
