# Bun 1.3.14 threadsafe `JSCallback` crash — repro kit

Bun < 1.4 corrupts the JS heap when a `JSCallback({ threadsafe: true })` is invoked from a
foreign native thread. In production this segfaults a long-running desktop app whose file
watcher (`@ff-labs/fff-bun` 0.10.1) delivers events through exactly such a callback
([soulforge#151](https://github.com/proxysoul/soulforge/issues/151): `panic(main thread):
Segmentation fault at address 0x0`, then `SIGILL` from Bun's panic handler).

This kit reproduces it two ways, in minutes, in a disposable container:

| File | What it proves |
|---|---|
| `fff-stress.js` | The real path: `FileFinder` + `watch()` subscriptions + file churn + `destroy()` cycles. Crashes Bun 1.3.14 in ~10–60s. |
| `stress.js` + `cbstress.c` | No fff at all — one pthread invoking a plain threadsafe `JSCallback`. Proves the bug is Bun's runtime, not fff's Rust. |

Root cause: `FFI_Callback_threadsafe_call` copied/destroyed `JSC::Strong` handles on the
calling (non-JS) thread. Fixed upstream by
[oven-sh/bun#31332](https://github.com/oven-sh/bun/pull/31332) (delivery race) and
[oven-sh/bun#34140](https://github.com/oven-sh/bun/pull/34140) (teardown race) — both landed
after 1.3.14 stable and exist only in the 1.4 line. Note: the `ptr`-instead-of-`u64` arg
workaround in fff-bun's `finder.ts` avoids the JSBigInt-allocation facet but not the Strong
race — 0.10.1 still crashes on 1.3.14.

Related upstream reports: [#33840](https://github.com/oven-sh/bun/issues/33840),
[#28113](https://github.com/oven-sh/bun/issues/28113),
[#24529](https://github.com/oven-sh/bun/issues/24529).

## Run it (Docker)

fff path — crash on 1.3.14:

```sh
docker run --rm -m 8g -v "$PWD":/repro -w /repro oven/bun:1.3.14 bash -c '
  bun install --silent
  REPRO_MS=180000 timeout -s KILL 300 bun fff-stress.js; echo EXIT=$?'
```

Expected: `panic(main thread): Segmentation fault …` within ~10–60s, non-zero exit, a
bun.report link.

Same workload — control on the fixed runtime:

```sh
docker run --rm -m 8g -v "$PWD":/repro -w /repro oven/bun:canary bash -c '
  bun install --silent
  REPRO_MS=180000 timeout -s KILL 300 bun fff-stress.js; echo EXIT=$?'
```

Expected: `SURVIVED 180s: cycles=… batches=… events=…`, `EXIT=0`.

Pure-Bun variant (no fff):

```sh
docker run --rm -v "$PWD":/repro -w /repro oven/bun:1.3.14 bash -c '
  apt-get update -qq >/dev/null && apt-get install -y -qq gcc >/dev/null
  cc -O2 -shared -fPIC -o libcbstress.so cbstress.c -lpthread
  timeout -s KILL 60 bun stress.js; echo EXIT=$?'
```

Expected: abort within seconds on 1.3.14. On `oven/bun:canary`: `SURVIVED 30s`, `EXIT=0`.

## Notes

- apple/container works identically:
  `container run --rm --cpus 4 --memory 8g --platform linux/arm64 -u root -v "$PWD":/repro -w /repro oven/bun:1.3.14 bash -lc '…'`
- The compiled shape (what hit production) also crashes:
  `bun build --compile fff-stress.js --outfile fffbin && ./fffbin`. Give the container
  **≥ 8 GB** for it — at 4 GB the kernel OOM-kills the harness before the crash (exit 137,
  not the bug).
- `linux/amd64` under Rosetta emulation distorts race timing: the pure-Bun repro still
  crashes; the fff one may outlive short windows. Run native arch or arm64.
- `REPRO_MS` bounds `fff-stress.js` (default 180000 ms). It self-exits 0 with `SURVIVED`
  when the bound passes without a crash — every run terminates either way.
- Verified 2026-07-29 on linux arm64 (native VM) and amd64 (Rosetta) containers, glibc.

## The ask

A watch delivery mode that needs no threadsafe `JSCallback` — e.g. a poll/drain call
(`fff_poll_watch_events(handle)`) invoked from the JS thread — would make the watcher safe on
every Bun version, including all 1.3.x still deployed. Also valuable: a documented guarantee
that `fff_destroy()` returns only after the native watcher can no longer invoke the callback
(the #34140 teardown class).

Field context: 3 identical production crashes per day, 7–40 min bridge uptime each,
Bun 1.3.14 x64 glibc, `StandaloneExecutable`.
