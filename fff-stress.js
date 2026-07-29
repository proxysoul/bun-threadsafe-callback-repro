// Repro A — Empryo's exact path: @ff-labs/fff-bun 0.10.1 FileFinder watcher
// (ONE threadsafe JSCallback trampoline) under file churn + JS heap churn,
// with repeated subscribe/unsubscribe + destroy() teardown cycles.
// Exercises both bun#31332 (delivery race) and bun#34140 (teardown race).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FileFinder } from "@ff-labs/fff-bun";

const root = join(process.cwd(), "watched");
mkdirSync(root, { recursive: true });

const RUNTIME_MS = Number(process.env.REPRO_MS ?? 180_000);
const start = Date.now();
let batches = 0;
let events = 0;
let cycles = 0;

function churn() {
  const j = [];
  for (let i = 0; i < 5000; i++) j.push({ i, s: `x${i}`.repeat(4) });
  return j.length;
}

async function cycle() {
  const created = FileFinder.create({
    basePath: root,
    frecencyDbPath: join(root, "..", "state", `frec-${cycles % 3}`),
    historyDbPath: join(root, "..", "state", `hist-${cycles % 3}`),
    aiMode: true,
  });
  if (!created.ok) {
    console.error("create failed:", created.error);
    process.exit(2);
  }
  const finder = created.value;
  await finder.waitForScan(30_000);
  for (let p = finder.getScanProgress(); p.ok && p.value && !p.value.isWatcherReady; p = finder.getScanProgress()) {
    await Bun.sleep(20);
  }
  const subs = [];
  for (let s = 0; s < 4; s++) {
    const sub = finder.watch((evs) => {
      batches++;
      events += evs.length;
    });
    if (sub.ok) subs.push(sub.value);
  }
  // Hammer the watcher (native thread → threadsafe trampoline) while the JS
  // thread churns allocations — the #31332 window.
  const until = Date.now() + 5_000;
  let i = 0;
  while (Date.now() < until) {
    for (let k = 0; k < 40; k++) writeFileSync(join(root, `f${(i + k) % 500}.txt`), String(i + k));
    i += 40;
    churn();
    await Bun.sleep(5);
  }
  // Teardown while batches are likely still in flight — the #34140 window.
  for (let s = 0; s < subs.length; s += 2) subs[s]();
  writeFileSync(join(root, "last-gasp.txt"), String(Date.now()));
  finder.destroy(); // closes the threadsafe JSCallback
  cycles++;
}

for (;;) {
  await cycle();
  const el = Date.now() - start;
  console.log(`cycle=${cycles} batches=${batches} events=${events} elapsed=${Math.round(el / 1000)}s`);
  if (el > RUNTIME_MS) {
    console.log(`SURVIVED ${Math.round(el / 1000)}s: cycles=${cycles} batches=${batches} events=${events}`);
    process.exit(0);
  }
}
