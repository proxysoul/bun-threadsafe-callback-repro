// Repro B — upstream shape (oven-sh/bun#33840): threadsafe JSCallback invoked
// from a foreign pthread while the JS thread churns heap allocations.
// Expected: Bun 1.3.14 panics within seconds; patched canary survives 30s.
import { CString, dlopen, FFIType, JSCallback } from "bun:ffi";
import { resolve } from "node:path";

const lib = dlopen(resolve(process.cwd(), "libcbstress.so"), {
  cbstress_start: { args: [FFIType.function], returns: FFIType.void },
  cbstress_burst: { args: [FFIType.u64_fast], returns: FFIType.void },
  cbstress_free: { args: [FFIType.ptr], returns: FFIType.void },
});

let seen = 0;
// module-scoped + strong-referenced → callback can never be GC'd
const cb = new JSCallback(
  (id, ptr) => {
    if (ptr) {
      new CString(ptr).toString();
      lib.symbols.cbstress_free(ptr);
    }
    seen++;
  },
  { args: [FFIType.u64_fast, FFIType.ptr], returns: FFIType.void, threadsafe: true },
);
lib.symbols.cbstress_start(cb.ptr);

let enqueued = 0;
function churn() {
  const j = [];
  for (let i = 0; i < 5000; i++) j.push({ i, s: `x${i}`.repeat(4) });
  return j.length;
}
const start = Date.now();
async function loop() {
  for (;;) {
    if (enqueued - seen < 200_000) {
      lib.symbols.cbstress_burst(20_000);
      enqueued += 20_000;
    }
    churn();
    if (Date.now() - start > 30_000) {
      console.log(`SURVIVED 30s: enqueued=${enqueued} seen=${seen}`);
      process.exit(0);
    }
    await new Promise((r) => setTimeout(r, 0));
  }
}
loop();
