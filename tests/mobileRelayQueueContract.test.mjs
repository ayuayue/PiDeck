import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const PLUGIN = "mobile-capacitor/android/app/src/main/java/com/pideck/mobile/RelayHttpPlugin.java";
const HELPER = "mobile-capacitor/android/app/src/main/java/com/pideck/mobile/RelayExecutor.java";

test("relay plugin uses the bounded abort-policy executor helper and keeps the generic saturation code", () => {
	const plugin = readFileSync(PLUGIN, "utf8");
	const helper = readFileSync(HELPER, "utf8");

	assert.match(helper, /MAX_PARALLEL_REQUESTS = 16/);
	assert.match(helper, /MAX_QUEUED_REQUESTS = 16/);
	assert.match(helper, /new ThreadPoolExecutor\(/);
	assert.match(helper, /new ArrayBlockingQueue<>\(maxQueuedRequests\)/);
	assert.match(helper, /new ThreadPoolExecutor\.AbortPolicy\(\)/);
	assert.doesNotMatch(plugin, /newFixedThreadPool|LinkedBlockingQueue|CallerRunsPolicy/);
	assert.doesNotMatch(helper, /new LinkedBlockingQueue|CallerRunsPolicy|Executors\./);

	assert.match(plugin, /private final RelayExecutor executor = new RelayExecutor\(new ThreadFactory\(\)/);
	assert.match(plugin, /executor\.execute\(relay\)/);
	assert.match(plugin, /catch \(RejectedExecutionException saturated\) \{\s*inFlight\.remove\(request\.id, relay\);\s*relay\.fail\(\);/s);
	assert.match(plugin, /void fail\(\) \{\s*if \(settled\.compareAndSet\(false, true\)\) \{\s*pluginCall\.reject\("Relay request failed", "relay-http-failed"\);/s);
	assert.match(plugin, /relay\.removeIfQueuedAfterCancel\(\);/);
});

test("relay cancellation removes only queued work immediately and leaves running cleanup to run finally", () => {
	const plugin = readFileSync(PLUGIN, "utf8");

	assert.match(plugin, /inFlight\.putIfAbsent\(request\.id, relay\)/);
	assert.match(
		plugin,
		/void cancel\(\) \{[\s\S]*?boolean cancelled = settled\.compareAndSet\(false, true\);\s*abort\(\);\s*boolean wasQueued = executor\.removeQueued\(this\);\s*if \(wasQueued\) \{[\s\S]*?inFlight\.remove\(request\.id, this\);[\s\S]*?\}\s*if \(cancelled\) \{\s*pluginCall\.reject\("Relay request cancelled", "relay-http-cancelled"\);/,
	);
	assert.match(plugin, /void removeIfQueuedAfterCancel\(\) \{[\s\S]*?if \(!aborted\) \{[\s\S]*?return;[\s\S]*?\}[\s\S]*?if \(executor\.removeQueued\(this\)\) \{\s*inFlight\.remove\(request\.id, this\);/s);
	assert.match(plugin, /\} finally \{\s*inFlight\.remove\(request\.id, this\);\s*\}/);
	assert.match(plugin, /void abort\(\) \{[\s\S]*?aborted = true;[\s\S]*?call\.cancel\(\);/);
	assert.match(plugin, /handleOnDestroy\(\) \{[\s\S]*?relay\.abort\(\);[\s\S]*?inFlight\.clear\(\);[\s\S]*?client\.dispatcher\(\)\.cancelAll\(\);[\s\S]*?executor\.shutdownNow\(\);/);
});
