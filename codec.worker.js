// Runs the encoder off the page's main thread. In: { id, ycc }. Out: { id, progress } … then { id, full, short, ms }.
import { encode, SHORT_BUDGET } from './codec.js';

onmessage = e => {
  const { id, ycc } = e.data, t0 = performance.now();
  let last = 0;
  try {
    const [full, short] = encode(ycc, [Infinity, SHORT_BUDGET], f => {
      const now = performance.now();
      if (now - last > 50 || f === 1) { last = now; postMessage({ id, progress: f }); }
    });
    postMessage({ id, full, short, ms: Math.round(performance.now() - t0) });
  } catch (err) {
    postMessage({ id, error: String(err?.message || err) });
  }
};
