use super::*;
use std::cell::Cell;

struct Repo(PathBuf);

impl Repo {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "pideck-write-{}",
            super::super::access::secret().unwrap()
        ));
        fs::create_dir(&root).unwrap();
        let repo = Self(root);
        repo.git(&["init", "--template=", "-b", "main"]);
        repo
    }

    fn git(&self, args: &[&str]) -> String {
        let output = command(&self.0).args(args).output().unwrap();
        assert!(
            output.status.success(),
            "{:?}: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout)
            .unwrap()
            .replace("\r\n", "\n")
    }

    fn put(&self, path: &str, data: &str) {
        let file = self.0.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, data).unwrap();
    }

    fn change(&self, op: &str, path: &str) -> ApiResult<Value> {
        run(&self.0, op, &json!({"path":path}), || Ok(()))
    }

    fn view(&self) -> Value {
        summary(&self.0).unwrap()
    }

    fn commit(&self, view: &Value) -> ApiResult<Value> {
        run(
            &self.0,
            "commit",
            &json!({"message":"本地提交\n\n说明", "tree":view["tree"]}),
            || Ok(()),
        )
    }
}

impl Drop for Repo {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn single_file_round_trip_preserves_worktree_and_handles_unborn_head_and_deletions() {
    let r = Repo::new();
    let path = "目录/-文件 a.txt";
    r.put(path, "first");
    r.put("other", "ignored by request");
    assert_eq!(r.view()["staged"], json!([]));
    assert!(!r.0.join(".git/index").exists());
    r.change("stage", path).unwrap();
    assert_eq!(r.view()["staged"], json!([path]));
    r.change("unstage", path).unwrap();
    assert_eq!(r.view()["staged"], json!([]));
    r.change("stage", path).unwrap();
    let seen = r.view();
    r.put(path, "worktree only");
    assert_eq!(r.view(), seen);
    r.commit(&seen).unwrap();
    assert_eq!(r.git(&["show", &format!("HEAD:{path}")]), "first");
    assert_eq!(
        r.git(&["log", "-1", "--format=%B"]).trim(),
        "本地提交\n\n说明"
    );
    assert_eq!(fs::read_to_string(r.0.join(path)).unwrap(), "worktree only");
    assert!(r.commit(&seen).is_err());
    assert!(r.commit(&r.view()).is_err());
    fs::remove_file(r.0.join(path)).unwrap();
    r.change("stage", path).unwrap();
    assert_eq!(r.view()["staged"], json!([path]));
    r.change("unstage", path).unwrap();
    assert!(!r.0.join(path).exists());
    assert_eq!(r.view()["staged"], json!([]));
}

#[test]
fn stale_content_and_invalid_requests_never_create_a_commit() {
    let r = Repo::new();
    r.put("a", "reviewed");
    r.change("stage", "a").unwrap();
    let seen = r.view();
    r.put("a", "replaced");
    r.git(&["add", "--", "a"]);
    assert_eq!(r.commit(&seen).unwrap_err().0, 409);
    let current = r.view();
    for b in [
        json!({"message":"x"}),
        json!({"message":"  ","tree":current["tree"]}),
        json!({"message":"a\u{0}b","tree":current["tree"]}),
    ] {
        assert!(run(&r.0, "commit", &b, || Ok(())).is_err());
    }
    assert_eq!(r.view(), current);
    assert!(r.git(&["branch", "--list"]).is_empty());
    assert!(r.change("push", "a").is_err());
}

#[test]
fn authorization_failure_and_foreign_locks_leave_the_index_intact() {
    let r = Repo::new();
    r.put("a", "one");
    r.change("stage", "a").unwrap();
    r.put("a", "two");
    let index = r.0.join(".git/index");
    let before = fs::read(&index).unwrap();
    let body = json!({"path":"a", "message":"test", "tree":r.view()["tree"]});
    for op in ["stage", "unstage", "commit"] {
        let calls = Cell::new(0);
        let error = run(&r.0, op, &body, || {
            calls.set(calls.get() + 1);
            Err(ApiError(403, "拒绝".into()))
        })
        .unwrap_err();
        assert_eq!(error.0, 403);
        assert_eq!(calls.get(), 1);
        assert_eq!(fs::read(&index).unwrap(), before);
        assert!(!r.0.join(".git/index.lock").exists());
    }
    r.put(".git/index.lock", "busy");
    assert!(r.change("stage", "a").is_err());
    assert_eq!(
        fs::read_to_string(r.0.join(".git/index.lock")).unwrap(),
        "busy"
    );
    assert_eq!(fs::read(index).unwrap(), before);
}

#[test]
fn subprojects_pathspecs_and_missing_directories_cannot_change_other_entries() {
    let r = Repo::new();
    r.put("src/a", "one");
    r.put("src/b", "two");
    r.git(&["add", "--", "src/a", "src/b"]);
    let sub = r.0.join("src");
    assert!(summary(&sub).is_err());
    assert!(run(&sub, "unstage", &json!({"path":"a"}), || Ok(())).is_err());
    for path in [
        "",
        ".",
        "..",
        "../src/a",
        "./src/a",
        "src",
        "src/",
        "src//a",
        "src/../src/a",
        ".git/config",
        "src/.GiT/HEAD",
        "src/*",
        "src/?",
        "src/[ab]",
        ":(glob)**",
        "C:/src/a",
        "/src/a",
        "src\\a",
        "src/a\0",
    ] {
        assert!(r.change("unstage", path).is_err(), "{path:?}");
    }
    let seen = r.view();
    fs::remove_dir_all(sub).unwrap();
    for op in ["stage", "unstage"] {
        assert!(r.change(op, "src").is_err());
        assert_eq!(r.view(), seen);
    }
    r.put("src", "directory replaced by one file");
    assert!(r.change("stage", "src").is_err());
    assert_eq!(r.git(&["ls-files"]), "src/a\nsrc/b\n");
}

#[test]
fn local_checks_cannot_add_unconfirmed_content_or_be_skipped() {
    let r = Repo::new();
    r.put("a", "seen");
    r.put("b", "unseen");
    r.change("stage", "a").unwrap();
    let seen = r.view();
    r.put(".git/hooks/pre-commit", "#!/bin/sh\ngit add -- b\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(
            r.0.join(".git/hooks/pre-commit"),
            fs::Permissions::from_mode(0o755),
        )
        .unwrap();
    }
    assert!(r.commit(&seen).is_err());
    assert!(r.git(&["branch", "--list"]).is_empty());
    assert_eq!(r.view(), seen);
}

#[test]
fn revoked_before_publication_drops_the_private_edit() {
    let r = Repo::new();
    r.put("a", "seen");
    let calls = Cell::new(0);
    let result = run(&r.0, "stage", &json!({"path":"a"}), || {
        calls.set(calls.get() + 1);
        if calls.get() < 3 {
            Ok(())
        } else {
            Err(ApiError(403, "已撤销".into()))
        }
    });
    assert_eq!(result.unwrap_err().0, 403);
    assert_eq!(r.view()["staged"], json!([]));
    assert!(!r.0.join(".git/index.lock").exists());
    assert!(!fs::read_dir(r.0.join(".git")).unwrap().any(|e| {
        e.unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("pideck-index-")
    }));
}

#[test]
fn switching_branch_or_configuring_local_checks_invalidates_a_commit() {
    let r = Repo::new();
    r.put("a", "one");
    r.change("stage", "a").unwrap();
    r.commit(&r.view()).unwrap();
    r.put("a", "two");
    r.change("stage", "a").unwrap();
    let seen = r.view();
    r.git(&["switch", "-c", "new-branch"]);
    assert_eq!(r.commit(&seen).unwrap_err().0, 409);
    r.put("checks/commit-msg", "#!/bin/sh\nexit 1\n");
    r.git(&["config", "--local", "core.hooksPath", "checks"]);
    let current = r.view();
    assert!(r.commit(&current).unwrap_err().1.contains("钩子"));
    assert_eq!(r.git(&["show", "HEAD:a"]), "one");
    assert_eq!(r.view(), current);
}

#[test]
fn rejects_hard_links_and_special_repository_states() {
    let r = Repo::new();
    r.put("a", "one");
    fs::hard_link(r.0.join("a"), r.0.join("alias")).unwrap();
    assert!(r.change("stage", "alias").is_err());
    r.put(".git/MERGE_HEAD", "pending");
    assert!(summary(&r.0).is_err());
    assert!(r.change("stage", "a").is_err());
    assert!(r.git(&["ls-files"]).is_empty());
}

#[test]
fn an_index_only_link_is_not_a_regular_deletion() {
    let r = Repo::new();
    r.put("target", "value");
    r.git(&["add", "--", "target"]);
    let oid = r.git(&["rev-parse", ":target"]);
    r.git(&[
        "update-index",
        "--add",
        "--cacheinfo",
        "120000",
        oid.trim(),
        "link",
    ]);
    let before = r.git(&["ls-files", "--stage"]);
    assert!(summary(&r.0).is_err());
    for op in ["stage", "unstage"] {
        assert!(r.change(op, "link").is_err());
    }
    assert_eq!(r.git(&["ls-files", "--stage"]), before);
}

#[test]
fn another_writer_cannot_extend_the_reviewed_index_during_final_authorization() {
    let r = Repo::new();
    r.put("a", "one");
    r.put("b", "two");
    r.put("c", "three");
    r.git(&["add", "--", "a", "b"]);
    let seen = r.view();
    assert_eq!(seen["staged"], json!(["a", "b"]));
    let attempted = Cell::new(false);
    let body = json!({"message":"reviewed", "tree":seen["tree"]});
    run(&r.0, "commit", &body, || {
        if r.0.join(".git/index.lock").exists() {
            attempted.set(true);
            let result = command(&r.0).args(["add", "--", "c"]).output().unwrap();
            assert!(!result.status.success());
        }
        Ok(())
    })
    .unwrap();
    assert!(attempted.get());
    assert_eq!(r.git(&["ls-tree", "--name-only", "HEAD"]), "a\nb\n");
    assert_eq!(r.view()["staged"], json!([]));
}

#[cfg(unix)]
#[test]
fn symlinks_including_dangling_and_staged_links_are_rejected() {
    use std::os::unix::fs::symlink;
    let r = Repo::new();
    r.put("dir/file", "content");
    symlink("dir", r.0.join("link")).unwrap();
    symlink("missing", r.0.join("dangling")).unwrap();
    for p in ["link", "link/file", "dangling"] {
        assert!(r.change("stage", p).is_err());
    }
    r.git(&["add", "--", "link"]);
    fs::remove_file(r.0.join("link")).unwrap();
    assert!(summary(&r.0).is_err());
    assert!(r.change("unstage", "link").is_err());
}
