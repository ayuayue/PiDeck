package dev.nsgo.pideckv2.runtime;

/** Host-JVM contract check; Android approval and windows still need device tests. */
public final class PhoneBridgeCancellationTest {
    private static final class Worker extends Thread {
        int interruptions;
        @Override public void interrupt() { interruptions++; }
    }
    private static void require(boolean value, String message) {
        if (!value) throw new AssertionError(message);
    }
    public static void main(String[] args) {
        Worker reused = new Worker();
        PhoneBridge.PendingRequest old = new PhoneBridge.PendingRequest(reused);
        old.finish();
        PhoneBridge.PendingRequest current = new PhoneBridge.PendingRequest(reused);
        old.cancel();
        require(reused.interruptions == 0 && !current.canceled.get(), "old socket canceled reused worker");
        current.cancel();
        require(reused.interruptions == 1 && current.canceled.get(), "live request was not canceled");
        current.finish();
        current.cancel();
        require(reused.interruptions == 1, "finished request interrupted a subsequent task");
        PhoneBridge.PendingRequest own = new PhoneBridge.PendingRequest(Thread.currentThread());
        own.cancel();
        require(Thread.interrupted() && own.canceled.get(), "waiting worker was not interrupted");
        System.out.println("PIDECK_CANCEL_CONTRACT_OK");
    }
}
