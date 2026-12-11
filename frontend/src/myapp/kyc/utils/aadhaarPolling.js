// A failed status check is not a failed Aadhaar verification.
// Bound automated reads; the authenticated backend owns session expiry.
export function createAadhaarPollingPolicy(now = Date.now) {
  const interval = 3500;
  const budget = 600000;
  let failures = 0;
  let nextAt = 0;
  let deadline = 0;
  let paused = false;

  function reset() {
    failures = 0;
    nextAt = 0;
    deadline = 0;
    paused = false;
  }

  function check() {
    if (paused) return "paused";
    const time = now();
    if (!deadline) deadline = time + budget;
    if (time >= deadline) {
      paused = true;
      return "timeout";
    }
    return time >= nextAt ? "ready" : "wait";
  }

  function success(manual = false) {
    const hadFailure = failures > 0 || paused;
    failures = 0;
    paused = false;
    const time = now();
    if (manual || !deadline) deadline = time + budget;
    nextAt = time + interval;
    return hadFailure;
  }

  function failure() {
    failures += 1;
    paused = failures >= 3;
    nextAt = now() + interval * 2 ** Math.min(failures, 3);
    return paused;
  }

  return { reset, check, success, failure };
}
