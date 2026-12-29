use super::*;
use std::cell::Cell;

// All test commands, including the production transport, are restricted to local files.
fn local(root: &Path, args: &[&str]) -> String {
    let output = command(root)
        .env("GIT_ALLOW_PROTOCOL", "file")
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}

struct Sandbox(PathBuf);
impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
impl Sandbox {
    fn new() -> Self {
        let r = Self(std::env::temp_dir().join(format!("pideck-sync-{}", secret().unwrap())));
        fs::create_dir(&r.0).unwrap();
        local(
            &r.0,
            &[
                "init",
                "--template=",
                "--bare",
                "-b",
                "release",
                "private.git",
            ],
        );
        for name in ["phone", "desktop"] {
            local(&r.0, &["init", "--template=", "-b", "main", name]);
            local(
                &r.0.join(name),
                &["remote", "add", "origin", "../private.git"],
            );
        }
        r.commit("phone", "初始提交");
        r.git("phone", &["push", "-u", "origin", "main:release"]);
        r.git("desktop", &["fetch", "origin"]);
        r.git("desktop", &["merge", "--ff-only", "origin/release"]);
        r
    }
    fn git(&self, name: &str, args: &[&str]) -> String {
        local(&self.0.join(name), args)
    }
    fn commit(&self, name: &str, text: &str) {
        fs::write(self.0.join(name).join("a"), text).unwrap();
        self.git(name, &["add", "a"]);
        self.git(name, &["commit", "-m", text]);
    }
    fn read(&self, op: &str) -> Value {
        sync(&self.0.join("phone"), op, &json!({}), || {
            panic!("read required write permission")
        })
        .unwrap()
    }
    fn confirm(&self) -> Value {
        json!({"snapshot":self.read("gitInfo")["snapshot"], "confirm":true})
    }
    fn write(&self, op: &str, body: &Value) -> ApiResult<Value> {
        sync(&self.0.join("phone"), op, body, || Ok(()))
    }
    fn remote(&self) -> String {
        self.git("private.git", &["rev-parse", "refs/heads/release"])
    }
}

#[test]
fn local_reads_do_not_fetch_or_disclose_remote_or_commit_credentials() {
    let r = Sandbox::new();
    r.git("phone", &["branch", "other"]);
    r.commit("phone", "Merge branch from https://example.invalid/project");
    let info = r.read("gitInfo");
    assert_eq!(info["branch"], "main");
    assert_eq!(info["branches"], json!(["main", "other"]));
    assert_eq!(info["upstream"], "origin/release");
    assert_eq!(info["ahead"], 1);
    assert!(!info.to_string().contains("private"));
    let log = r.read("gitLog");
    assert_eq!(log["commits"][1]["subject"], "初始提交");
    assert!(!log.to_string().contains("example"));
    assert!(!r.0.join("phone/.git/FETCH_HEAD").exists());
    r.git("phone", &["switch", "--detach"]);
    assert!(r.read("gitInfo")["snapshot"].is_null());
    assert_eq!(r.read("gitLog")["commits"].as_array().unwrap().len(), 2);
    r.git("phone", &["switch", "other"]);
    assert!(r.read("gitInfo")["snapshot"].is_null());
}

#[test]
fn only_confirmed_fast_forwards_reach_the_reviewed_upstream() {
    let r = Sandbox::new();
    r.commit("desktop", "upstream update");
    r.git("desktop", &["push", "origin", "main:release"]);
    let pull = r.confirm();
    assert!(
        r.write("gitPull", &json!({"snapshot":pull["snapshot"]}))
            .is_err()
    );
    assert!(r.write("gitPull", &json!({"confirm":true})).is_err());
    assert_eq!(r.write("gitPull", &pull).unwrap()["ok"], true);
    assert_eq!(r.git("phone", &["rev-parse", "HEAD"]), r.remote());
    assert!(r.write("gitPull", &pull).is_err());
    r.commit("phone", "phone update");
    assert_eq!(r.write("gitPull", &r.confirm()).unwrap()["upToDate"], true);
    r.git("phone", &["tag", "-a", "extra", "-m", "extra"]);
    r.git("phone", &["config", "push.followTags", "true"]);
    r.git("phone", &["config", "remote.origin.push", "+main:other"]);
    let push = r.confirm();
    assert_eq!(r.write("gitPush", &push).unwrap()["ok"], true);
    assert_eq!(r.git("phone", &["rev-parse", "HEAD"]), r.remote());
    assert_eq!(
        r.git("private.git", &["for-each-ref", "--format=%(refname)"]),
        "refs/heads/release"
    );
    assert!(r.write("gitPush", &push).is_err());
}

#[test]
fn stale_dirty_redirected_and_revoked_writes_are_rejected() {
    let r = Sandbox::new();
    let old = r.remote();
    let stale = r.confirm();
    r.commit("phone", "local");
    assert!(r.write("gitPush", &stale).is_err());
    let body = r.confirm();
    let root = r.0.join("phone");
    let count = Cell::new(0);
    let denied = sync(&root, "gitPush", &body, || {
        count.set(count.get() + 1);
        if count.get() == 1 {
            Ok(())
        } else {
            Err(ApiError(403, "revoked".into()))
        }
    });
    assert_eq!(denied.unwrap_err().0, 403);
    assert!(r.write("gitPush", &body).is_err());
    for op in ["gitPull", "gitPush"] {
        let clean = r.confirm();
        fs::write(root.join("untracked"), "keep").unwrap();
        assert!(r.read("gitInfo")["snapshot"].is_null());
        assert!(r.write(op, &clean).is_err());
        fs::remove_file(root.join("untracked")).unwrap();
    }
    r.git("phone", &["config", "remote.origin.mirror", "true"]);
    assert!(r.read("gitInfo")["snapshot"].is_null());
    r.git("phone", &["config", "--unset", "remote.origin.mirror"]);
    let body = r.confirm();
    for field in ["force", "remote", "branch", "refspec"] {
        let mut injected = body.clone();
        injected[field] = json!("other");
        assert_eq!(r.write("gitPush", &injected).unwrap_err().0, 400);
    }
    r.git(
        "phone",
        &["remote", "set-url", "--push", "origin", "../other.git"],
    );
    assert!(r.read("gitInfo")["snapshot"].is_null());
    assert!(r.write("gitPush", &body).is_err());
    r.git("phone", &["config", "--unset", "remote.origin.pushurl"]);
    let body = r.confirm();
    r.git(
        "phone",
        &["remote", "set-url", "origin", ".././private.git"],
    );
    assert!(r.write("gitPush", &body).is_err());
    assert_eq!(r.remote(), old);
}

#[test]
fn changing_branch_during_authorization_does_not_advance_another_branch() {
    let r = Sandbox::new();
    let old = r.remote();
    r.commit("desktop", "new upstream");
    r.git("desktop", &["push", "origin", "main:release"]);
    let calls = Cell::new(0);
    let result = sync(&r.0.join("phone"), "gitPull", &r.confirm(), || {
        calls.set(calls.get() + 1);
        if calls.get() == 3 {
            r.git("phone", &["switch", "-c", "other"]);
        }
        Ok(())
    });
    assert_eq!(result.unwrap_err().0, 409);
    assert_eq!(calls.get(), 3);
    assert_eq!(r.git("phone", &["rev-parse", "HEAD"]), old);
    assert_eq!(r.git("phone", &["rev-parse", "main"]), old);
}

#[test]
fn tracking_ref_must_not_rewind_even_when_the_new_tip_contains_head() {
    let r = Sandbox::new();
    let old = r.remote();
    r.commit("desktop", "ahead");
    r.git("desktop", &["push", "origin", "main:release"]);
    r.git("phone", &["fetch", "origin"]);
    let body = r.confirm();
    r.git("private.git", &["update-ref", "refs/heads/release", &old]);
    assert!(r.write("gitPull", &body).is_err());
    assert_eq!(r.git("phone", &["rev-parse", "HEAD"]), old);
    assert_eq!(
        r.git("phone", &["rev-parse", "origin/release"]),
        r.git("desktop", &["rev-parse", "HEAD"])
    );
}

#[test]
fn diverged_remote_never_merges_or_force_pushes() {
    let r = Sandbox::new();
    r.commit("phone", "phone update");
    r.commit("desktop", "desktop update");
    r.git("desktop", &["push", "origin", "main:release"]);
    let head = r.git("phone", &["rev-parse", "HEAD"]);
    let remote = r.remote();
    for op in ["gitPush", "gitPull"] {
        assert!(r.write(op, &r.confirm()).is_err());
    }
    assert_eq!(r.remote(), remote);
    assert_eq!(r.git("phone", &["rev-parse", "HEAD"]), head);
    assert_eq!(r.git("phone", &["status", "--porcelain"]), "");
}
