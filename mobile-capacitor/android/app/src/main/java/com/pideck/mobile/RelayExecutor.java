package com.pideck.mobile;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * Bounded executor for {@link RelayHttpPlugin} relay calls.
 *
 * <p>At most {@link #MAX_PARALLEL_REQUESTS} calls run at once and at most
 * {@link #MAX_QUEUED_REQUESTS} calls wait for a worker. Saturation rejects synchronously through
 * {@link ThreadPoolExecutor.AbortPolicy}: the submitting thread never executes the task and
 * nothing is retried or replayed by the pool.
 */
final class RelayExecutor {

    static final int MAX_PARALLEL_REQUESTS = 16;
    /** Long polls can hold every worker, so keep only a small finite waiting list. */
    static final int MAX_QUEUED_REQUESTS = 16;

    private final ThreadPoolExecutor executor;

    RelayExecutor(ThreadFactory threadFactory) {
        this(MAX_PARALLEL_REQUESTS, MAX_QUEUED_REQUESTS, threadFactory);
    }

    RelayExecutor(int maxParallelRequests, int maxQueuedRequests, ThreadFactory threadFactory) {
        if (maxParallelRequests <= 0 || maxQueuedRequests <= 0) {
            throw new IllegalArgumentException("executor bounds must be positive");
        }
        // core == max keeps the worker count fixed; the array queue bounds waiting work instead
        // of growing without limit like newFixedThreadPool's LinkedBlockingQueue.
        this.executor = new ThreadPoolExecutor(
                maxParallelRequests,
                maxParallelRequests,
                0L,
                TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(maxQueuedRequests),
                threadFactory,
                new ThreadPoolExecutor.AbortPolicy());
    }

    void execute(Runnable task) {
        executor.execute(task);
    }

    /**
     * Removes a task that has not started yet, returning true only when it was still queued and
     * will therefore never run. A task already taken by a worker returns false: it is running and
     * must clean itself up when it finishes.
     */
    boolean removeQueued(Runnable task) {
        return executor.remove(task);
    }

    /** Discards queued work and interrupts workers, matching plugin destruction. */
    void shutdownNow() {
        executor.shutdownNow();
    }
}
