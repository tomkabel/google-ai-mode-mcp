// Fault injection for the deterministic sibling of tests/orphan-shutdown.test.ts.
//
// A real pipe whose reader is gone delivers EPIPE to the writer as an
// ASYNCHRONOUS 'error' event. `console.error` swallows only SYNCHRONOUS write
// errors, so in a live session the defect surfaces only when the async error
// wins the race against the shutdown path — which is why the frozen test's red
// varies with machine load (measured: 3 reds in 15 runs at the pre-fix commit).
//
// This wrapper forces every process.stderr write onto a later tick, so the
// failure can never be swallowed synchronously and the red becomes repeatable.
// It does not patch the server: it only changes *when* the write to a dead pipe
// reports its error, i.e. it makes the real-world race always resolve the
// hostile way. Verified: at the pre-fix commit the server then exits 1 with an
// uncaughtException 3/3 runs; with the shutdown fix it exits 0 3/3 runs.
//
// DEAD_STDERR_PROBE: when set, each deferred write records one line as it runs —
// "error" if the write reported an error (the EPIPE from the dead reader), "ok"
// otherwise. The gate reads it back and requires an "error" line, so a green run
// cannot come from a queued write that process.exit(0) cancelled before it ever
// reached the dead pipe.
import { appendFileSync } from "node:fs";

const probe = process.env.DEAD_STDERR_PROBE;
const real = process.stderr.write.bind(process.stderr);
process.stderr.write = function (chunk, enc, cb) {
  setImmediate(() => {
    const done = (err) => {
      if (probe) {
        try {
          appendFileSync(probe, err ? "error\n" : "ok\n");
        } catch {
          /* the probe is best-effort; a write failure must not mask the real test */
        }
      }
      if (typeof cb === "function") cb(err);
    };
    try {
      // If `enc` is a function it is really the callback (write(chunk, cb)).
      if (typeof enc === "function") real(chunk, done);
      else real(chunk, enc, done);
    } catch (e) {
      done(e);
    }
  });
  return true;
};
