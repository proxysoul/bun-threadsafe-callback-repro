// pthread port of the GCD repro from oven-sh/bun#33840.
// cc -O2 -shared -fPIC -o libcbstress.so cbstress.c -lpthread
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef void (*completion_cb)(uint64_t request_id, char *payload);
static completion_cb g_cb;
static atomic_ullong g_id = 1;
static atomic_ullong g_pending = 0;
static atomic_int g_running = 0;
static pthread_t g_thread;

// ONE serial worker thread: cross-thread but never concurrent — the exact
// shape of fff's single native watcher thread invoking the JS trampoline.
static void *worker(void *arg) {
  (void)arg;
  while (atomic_load(&g_running)) {
    if (atomic_load(&g_pending) == 0) {
      usleep(100);
      continue;
    }
    atomic_fetch_sub(&g_pending, 1);
    uint64_t id = atomic_fetch_add(&g_id, 1);
    char b[96];
    int n = snprintf(b, sizeof b, "{\"ok\":true,\"id\":%llu}", (unsigned long long)id);
    char *p = malloc((size_t)n + 1);
    memcpy(p, b, (size_t)n + 1);
    if (g_cb) g_cb(id, p); // threadsafe JSCallback, from a foreign pthread
  }
  return NULL;
}

void cbstress_start(completion_cb cb) {
  g_cb = cb;
  atomic_store(&g_running, 1);
  pthread_create(&g_thread, NULL, worker, NULL);
}

void cbstress_burst(uint64_t count) { atomic_fetch_add(&g_pending, count); }

void cbstress_free(char *p) { free(p); }
