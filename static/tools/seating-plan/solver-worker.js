import highsLoader from "https://unpkg.com/highs@1.16.0/build/highs.mjs";
import { solvePlan } from "./solver-model.js";

let highsPromise = null;

function getHighs() {
  if (!highsPromise) {
    highsPromise = highsLoader({
      locateFile: (file) => `https://unpkg.com/highs@1.16.0/build/${file}`,
    }).catch((err) => {
      highsPromise = null;
      throw err;
    });
  }
  return highsPromise;
}

// Pre-warm HiGHS WASM in background so first Make plan click is fast.
getHighs().catch(() => {});

self.addEventListener("message", async (event) => {
  const { id, plan, timeoutMs = 15000 } = event.data || {};
  const startedAt = Date.now();
  try {
    const highs = await getHighs();
    self.postMessage({ id, type: "solving" });
    const result = solvePlan(highs, plan, { timeoutMs });
    self.postMessage({
      id,
      type: "result",
      ok: true,
      durationMs: result.durationMs,
      snapshot: result.snapshot,
    });
  } catch (err) {
    self.postMessage({
      id,
      type: "result",
      ok: false,
      durationMs: Math.max(1, Date.now() - startedAt),
      errorMessage:
        err && typeof err.message === "string" && err.message.trim()
          ? err.message
          : "Failed to run the seating solver.",
    });
  }
});
