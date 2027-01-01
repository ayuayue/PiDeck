import assert from "node:assert/strict";
import { test } from "node:test";
import { androidReleaseFeeds, releaseAsset, releaseOrder, tryUpdateFeeds, retryableUpdateError, sameUpdateTarget, selectedUpdateSource, updateFeed, updateFeeds } from "../ui/updateSources.ts";

test("source order preserves channel, preference and the active download source", () => {
  const prefs = { channel: "beta", updateSource: "atomgit", cnbRepo: "team/PiDeck" };
  const feeds = updateFeeds(prefs);
  assert.deepEqual(feeds.map((feed) => feed.source), ["atomgit", "cnb", "github"]);
  assert.ok(feeds.every((feed) => feed.url.endsWith("/nsh-beta/latest.json")));
  assert.equal(feeds[1].url, "https://api.cnb.cool/team/PiDeck/-/releases/download/nsh-beta/latest.json");
  assert.equal(updateFeeds(prefs, feeds[2].url)[0].source, "github");
  assert.deepEqual(updateFeeds({ ...prefs, autoFallback: false }).map((feed) => feed.source), ["atomgit"]);
  assert.deepEqual(updateFeeds({ channel: "stable" }).map((feed) => feed.source), ["atomgit", "github"]);
});

test("shared stable release assets use AtomGit, CNB, and GitHub with the low-latency default order", () => {
  const prefs = { updateSource: "atomgit", cnbRepo: "team/PiDeck", autoFallback: true };
  assert.equal(releaseAsset("atomgit", "nsh-mobile-stable", "PiDeckRemote.apk", prefs.cnbRepo),
    "https://atomgit.com/ayuayue/PiDeck/releases/download/nsh-mobile-stable/PiDeckRemote.apk");
  assert.deepEqual(androidReleaseFeeds(prefs).map(feed => feed.source), ["atomgit", "cnb", "github"]);
  assert.equal(androidReleaseFeeds({ ...prefs, autoFallback: false }).length, 1);
  assert.deepEqual(releaseOrder("cnb", ["atomgit", "cnb", "github"]), ["cnb", "atomgit", "github"]);
  assert.equal(releaseAsset("cnb", "nsh-mobile-stable", "PiDeckRemote.apk", "../bad"), "");
});

test("Android package checks fall through mirrors in the shared order", async () => {
  const attempted = [];
  const { result, feed } = await tryUpdateFeeds(androidReleaseFeeds({ cnbRepo: "team/PiDeck", autoFallback: true }), async candidate => {
    attempted.push(candidate.source);
    if (candidate.source === "atomgit") throw new Error("HTTP 404");
    return candidate.url;
  }, () => {});
  assert.deepEqual(attempted, ["atomgit", "cnb"]);
  assert.equal(feed.source, "cnb");
  assert.equal(result, "https://api.cnb.cool/team/PiDeck/-/releases/download/nsh-mobile-stable/PiDeckRemote.apk");
});

test("legacy custom and local feeds remain isolated from public sources", () => {
  const prefs = { channel: "stable", customFeedUrl: " http://127.0.0.1:4173/latest.json " };
  assert.equal(selectedUpdateSource(prefs), "custom");
  assert.deepEqual(updateFeeds(prefs).map((feed) => feed.url), ["http://127.0.0.1:4173/latest.json"]);
  assert.equal(selectedUpdateSource({ ...prefs, updateSource: "github" }), "github");
  assert.equal(updateFeed("cnb", "stable", {}).url, "");
});

test("rate limits and network failures advance once per source", async () => {
  const feeds = updateFeeds({ channel: "stable", updateSource: "github", cnbRepo: "team/PiDeck" });
  const attempted = [];
  const switched = [];
  const result = await tryUpdateFeeds(feeds, async (feed) => {
    attempted.push(feed.source);
    if (feed.source === "github") throw new Error("HTTP 429 Too Many Requests");
    if (feed.source === "atomgit") throw new Error("connection timed out");
    return "verified";
  }, (feed) => switched.push(feed.source));
  assert.equal(result.result, "verified");
  assert.equal(result.feed.source, "cnb");
  assert.deepEqual(attempted, ["github", "atomgit", "cnb"]);
  assert.deepEqual(switched, ["atomgit", "cnb"]);
});

test("all unavailable sources produce a bounded error with each failed source", async () => {
  let attempts = 0;
  await assert.rejects(tryUpdateFeeds(updateFeeds({ channel: "stable" }), async () => {
    attempts += 1;
    throw new Error("HTTP 503");
  }, () => {}), (error) => error.message.includes("GitHub: HTTP 503") && error.message.includes("AtomGit: HTTP 503"));
  assert.equal(attempts, 2);
});

test("signature, integrity, permission and cancellation errors stop immediately", async () => {
  for (const message of ["invalid signature", "SHA256 mismatch", "permission denied", "AbortError", "签名校验失败"]) {
    let attempts = 0;
    await assert.rejects(tryUpdateFeeds(updateFeeds({ channel: "stable" }), async () => {
      attempts += 1;
      throw new Error(message);
    }, () => assert.fail("must not switch")), { message });
    assert.equal(attempts, 1);
  }
  assert.equal(retryableUpdateError(new Error("unexpected programming error")), false);
  assert.equal(retryableUpdateError(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })), true);
});

test("a valid up-to-date result does not trigger unnecessary requests", async () => {
  let attempts = 0;
  const result = await tryUpdateFeeds(updateFeeds({ channel: "stable" }), async () => {
    attempts += 1;
    return null;
  }, () => assert.fail("must not switch"));
  assert.equal(result.result, null);
  assert.equal(attempts, 1);
});

test("download failover requires the same kind, version and package build", () => {
  const target = { kind: "package", version: "0.2.0", build: 42 };
  assert.equal(sameUpdateTarget(target, { ...target }), true);
  assert.equal(sameUpdateTarget(target, null), false);
  assert.equal(sameUpdateTarget(target, { ...target, build: 41 }), false);
  assert.equal(sameUpdateTarget(target, { ...target, version: "0.3.0" }), false);
  assert.equal(sameUpdateTarget(target, { ...target, kind: "shell" }), false);
  assert.equal(sameUpdateTarget({ kind: "shell", version: "0.2.0" }, { kind: "shell", version: "0.2.0" }), true);
});
