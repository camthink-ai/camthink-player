/** Minimal pthread probe: no FFmpeg, verifies that the emscripten threading mechanism works in this environment. */
#include <emscripten.h>
#include <pthread.h>
#include <stdint.h>

static pthread_mutex_t g_mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t g_cv = PTHREAD_COND_INITIALIZER;
static int g_go = 0;

static void *worker(void *arg) {
    /* FFmpeg slice worker pattern: condvar wait for work + compute loop */
    pthread_mutex_lock(&g_mu);
    while (!g_go) pthread_cond_wait(&g_cv, &g_mu);
    pthread_mutex_unlock(&g_mu);
    volatile uint64_t acc = 0;
    for (int i = 0; i < 2000000; i++) acc += (uint64_t)i;
    return (void *)(intptr_t)acc;
}

EMSCRIPTEN_KEEPALIVE
int ProbeStart(int n) {
    pthread_t t[6];
    int created = 0;
    for (int i = 0; i < n && i < 6; i++) {
        if (pthread_create(&t[i], NULL, worker, NULL) == 0) created++;
    }
    pthread_mutex_lock(&g_mu);
    g_go = 1;
    pthread_cond_broadcast(&g_cv);
    pthread_mutex_unlock(&g_mu);
    for (int i = 0; i < created; i++) pthread_join(t[i], NULL);
    return created;
}
