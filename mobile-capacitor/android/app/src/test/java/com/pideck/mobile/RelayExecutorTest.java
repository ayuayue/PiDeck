package com.pideck.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.Test;

/**
 * Behavior of the production bounded relay executor in {@link RelayExecutor}. These tests drive
 * the real helper with blocking tasks; no fake copy of the pool logic is involved.
 */
public class RelayExecutorTest {

    private static ThreadFactory daemonThreads(String prefix) {
        AtomicInteger next = new AtomicInteger();
        return runnable -> {
            Thread thread = new Thread(runnable, prefix + next.incrementAndGet());
            thread.setDaemon(true);
            return thread;
        };
    }

    @Test(timeout = 15000)
    public void saturationRejectsSynchronouslyWithoutRunningTheRejectedTask() throws Exception {
        RelayExecutor executor = new RelayExecutor(daemonThreads("relay-sat-"));
        int workers = RelayExecutor.MAX_PARALLEL_REQUESTS;
        int queued = RelayExecutor.MAX_QUEUED_REQUESTS;
        CountDownLatch workersStarted = new CountDownLatch(workers);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch queuedDone = new CountDownLatch(queued);
        AtomicInteger active = new AtomicInteger();
        AtomicInteger maxActive = new AtomicInteger();
        AtomicBoolean rejectedRan = new AtomicBoolean();
        try {
            for (int i = 0; i < workers; i += 1) {
                executor.execute(() -> {
                    int now = active.incrementAndGet();
                    maxActive.accumulateAndGet(now, Math::max);
                    workersStarted.countDown();
                    try {
                        release.await();
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                    } finally {
                        active.decrementAndGet();
                    }
                });
            }
            assertTrue("workers did not start", workersStarted.await(5, TimeUnit.SECONDS));

            for (int i = 0; i < queued; i += 1) {
                executor.execute(queuedDone::countDown);
            }
            // All sixteen workers are busy, so the sixteen queued tasks must still be waiting.
            assertEquals(queued, queuedDone.getCount());

            try {
                executor.execute(() -> rejectedRan.set(true));
                fail("expected the 33rd task to be rejected");
            } catch (RejectedExecutionException expected) {
                // AbortPolicy rejects on the submitting thread; it never runs the task here.
            }
            assertFalse(rejectedRan.get());

            release.countDown();
            assertTrue("queued tasks did not complete", queuedDone.await(5, TimeUnit.SECONDS));
            assertFalse(rejectedRan.get());
            assertTrue("running tasks exceeded the worker cap: " + maxActive.get(), maxActive.get() <= workers);
            assertEquals(workers, maxActive.get());
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }

    @Test(timeout = 15000)
    public void concurrencyNeverExceedsTheWorkerCap() throws Exception {
        RelayExecutor executor = new RelayExecutor(daemonThreads("relay-cap-"));
        int workers = RelayExecutor.MAX_PARALLEL_REQUESTS;
        int total = workers * 2;
        CountDownLatch workersStarted = new CountDownLatch(workers);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch done = new CountDownLatch(total);
        AtomicInteger active = new AtomicInteger();
        AtomicInteger maxActive = new AtomicInteger();
        try {
            for (int i = 0; i < workers; i += 1) {
                executor.execute(() -> {
                    int now = active.incrementAndGet();
                    maxActive.accumulateAndGet(now, Math::max);
                    try {
                        workersStarted.countDown();
                        release.await();
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                    } finally {
                        active.decrementAndGet();
                        done.countDown();
                    }
                });
            }
            assertTrue(workersStarted.await(5, TimeUnit.SECONDS));
            for (int i = 0; i < workers; i += 1) {
                executor.execute(() -> {
                    int now = active.incrementAndGet();
                    maxActive.accumulateAndGet(now, Math::max);
                    active.decrementAndGet();
                    done.countDown();
                });
            }

            assertEquals(workers, active.get());
            release.countDown();
            assertTrue("all tasks did not finish", done.await(5, TimeUnit.SECONDS));
            assertTrue("concurrency exceeded cap: " + maxActive.get(), maxActive.get() <= workers);
            assertEquals(workers, maxActive.get());
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }

    @Test(timeout = 15000)
    public void cancelledQueuedTaskNeverRunsAndFreesItsQueueSlot() throws Exception {
        RelayExecutor executor = new RelayExecutor(daemonThreads("relay-cancel-"));
        int workers = RelayExecutor.MAX_PARALLEL_REQUESTS;
        int queued = RelayExecutor.MAX_QUEUED_REQUESTS;
        CountDownLatch workersStarted = new CountDownLatch(workers);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch fillersDone = new CountDownLatch(queued);
        CountDownLatch afterDone = new CountDownLatch(1);
        AtomicBoolean cancelledRan = new AtomicBoolean();

        Runnable cancelled = () -> cancelledRan.set(true);
        try {
            for (int i = 0; i < workers; i += 1) {
                executor.execute(() -> {
                    workersStarted.countDown();
                    try {
                        release.await();
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                    }
                });
            }
            assertTrue(workersStarted.await(5, TimeUnit.SECONDS));

            executor.execute(cancelled);
            assertTrue("queued task should be removable", executor.removeQueued(cancelled));
            assertFalse("already removed task should not be removable twice", executor.removeQueued(cancelled));

            // Sixteen new tasks fit because cancelling the queued task freed its slot.
            for (int i = 0; i < queued; i += 1) {
                executor.execute(fillersDone::countDown);
            }
            try {
                executor.execute(() -> {});
                fail("expected the queue to remain bounded");
            } catch (RejectedExecutionException expected) {
                // full again after the freed slot was reused
            }

            release.countDown();
            assertTrue("queued fillers did not complete", fillersDone.await(5, TimeUnit.SECONDS));
            executor.execute(afterDone::countDown);
            assertTrue("post-cancel task did not run", afterDone.await(5, TimeUnit.SECONDS));
            assertFalse("cancelled queued task must never execute", cancelledRan.get());
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }

    @Test(timeout = 10000)
    public void removeQueuedLeavesARunningTaskForItsOwnCleanup() throws Exception {
        RelayExecutor executor = new RelayExecutor(daemonThreads("relay-running-"));
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch finished = new CountDownLatch(1);
        Runnable running = () -> {
            started.countDown();
            try {
                release.await();
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            } finally {
                finished.countDown();
            }
        };
        try {
            executor.execute(running);
            assertTrue(started.await(5, TimeUnit.SECONDS));
            assertFalse("running task must not be reported as queued", executor.removeQueued(running));
            assertEquals(1, finished.getCount());
            release.countDown();
            assertTrue(finished.await(5, TimeUnit.SECONDS));
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }

    @Test(timeout = 15000)
    public void shutdownNowDiscardsQueuedWorkAndRejectsLaterSubmissions() throws Exception {
        RelayExecutor executor = new RelayExecutor(daemonThreads("relay-shutdown-"));
        int workers = RelayExecutor.MAX_PARALLEL_REQUESTS;
        int queued = 5;
        CountDownLatch workersStarted = new CountDownLatch(workers);
        CountDownLatch interrupted = new CountDownLatch(workers);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger queuedRan = new AtomicInteger();
        AtomicBoolean rejectedRan = new AtomicBoolean();
        try {
            for (int i = 0; i < workers; i += 1) {
                executor.execute(() -> {
                    workersStarted.countDown();
                    try {
                        release.await();
                    } catch (InterruptedException stopped) {
                        interrupted.countDown();
                    }
                });
            }
            assertTrue(workersStarted.await(5, TimeUnit.SECONDS));
            for (int i = 0; i < queued; i += 1) {
                executor.execute(queuedRan::incrementAndGet);
            }

            executor.shutdownNow();

            try {
                executor.execute(() -> rejectedRan.set(true));
                fail("expected execute after shutdown to be rejected");
            } catch (RejectedExecutionException expected) {
                // shut down executor refuses new work
            }
            assertTrue("running workers were not interrupted", interrupted.await(5, TimeUnit.SECONDS));
            assertEquals("queued work ran during shutdown", 0, queuedRan.get());
            assertFalse(rejectedRan.get());
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }
}
