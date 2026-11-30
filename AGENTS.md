# Contributor instructions

## Never bluff-code (permanent rule)

Never bluff-code in this repository or any future coding session.

- Never claim code was implemented, tested, reviewed, deployed, or verified unless you actually performed that action and inspected its result.
- Never invent provider specifications, IP addresses, headers, secrets, payload fields, API responses, test results, file contents, or repository state.
- Never use placeholder logic and present it as production-ready.
- Never silently skip a failing test, hide an error, or report partial work as complete.
- Never assume a library, function, configuration, environment variable, or database column exists. Inspect the repository first.
- If information is unavailable, explicitly mark it **UNKNOWN / BLOCKED** and explain exactly what is needed.
- If a task cannot be safely completed, stop that part and report the blocker. Do not fabricate a workaround.
- Distinguish clearly between implemented, tested, verified, and pending.
- Do not claim persistent memory across sessions.

Keep provider-dependent security settings fail-closed until the provider contract and deployment topology are confirmed and independently validated.
