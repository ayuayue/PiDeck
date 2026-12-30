use super::*;
use std::cell::Cell;

struct Project(PathBuf);

impl Project {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("pideck-edit-{}", secret().unwrap()));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
    fn read(&self, path: &str) -> ApiResult<Value> {
        run(&self.0, "editRead", &json!({ "path":path }), || Ok(()))
    }
    fn save(&self, request: &Value) -> ApiResult<Value> {
        run(&self.0, "editSave", request, || Ok(()))
    }
    fn change(&self, path: &str, text: &str) -> Value {
        json!({"path":path,"version":self.read(path).unwrap()["version"],"content":text})
    }
}
impl Drop for Project {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn preserves_encoding_line_endings_and_permissions() {
    let project = Project::new();
    let path = project.0.join("脚本.js");
    for (raw, eol, expected) in [
        ("\u{feff}一\r\n二\r\n", "CRLF", "\u{feff}一\r\n三\r\n"),
        ("一\n二\n", "LF", "一\n三\n"),
        ("一\r二\r", "CR", "一\r三\r"),
        ("一\r\n二\n", "mixed", "一\r\n三\n"),
    ] {
        fs::write(&path, raw).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o750)).unwrap();
        }
        let permissions = path.metadata().unwrap().permissions();
        let result = project.read("脚本.js").unwrap();
        assert_eq!(result["content"], "一\n二\n");
        assert_eq!(result["eol"], eol);
        assert_eq!(result["bom"], raw.starts_with(BOM));
        if eol == "mixed" {
            assert_eq!(
                project.save(&project.change("脚本.js", "a")).unwrap_err().0,
                409
            );
        }
        let request = project.change("脚本.js", "一\n三\n");
        assert_eq!(project.save(&request).unwrap()["ok"], true);
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
        assert_eq!(path.metadata().unwrap().permissions(), permissions);
        assert_eq!(project.save(&request).unwrap_err().0, 409);
    }
    fs::write(&path, "").unwrap();
    project
        .save(&project.change("脚本.js", "无尾换行"))
        .unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "无尾换行");
    project.save(&project.change("脚本.js", "")).unwrap();
    assert_eq!(fs::metadata(path).unwrap().len(), 0);
}

#[test]
fn rejects_unknown_or_stale_revisions_even_for_identical_normalized_text() {
    let project = Project::new();
    let path = project.0.join("a");
    fs::write(&path, "one\n").unwrap();
    fs::write(project.0.join("b"), "one\n").unwrap();
    let request = project.change("a", "two\n");
    assert!(project.save(&json!({"path":"a","content":"two"})).is_err());
    assert!(
        project
            .save(&json!({"path":"b","content":"two","version":request["version"]}))
            .is_err()
    );
    fs::write(&path, "one\r\n").unwrap();
    assert_eq!(project.save(&request).unwrap_err().0, 409);
    assert_eq!(fs::read_to_string(&path).unwrap(), "one\r\n");
    fs::remove_file(&path).unwrap();
    assert!(project.save(&request).is_err());
    assert!(!path.exists());
}

#[test]
fn rechecks_authority_and_contents_before_replacement_and_cleans_up() {
    let project = Project::new();
    let path = project.0.join("a");
    for revoke in [true, false] {
        fs::write(&path, "old").unwrap();
        let request = project.change("a", "new");
        let already_checked = Cell::new(false);
        let result = run(&project.0, "editSave", &request, || {
            if already_checked.replace(true) {
                if revoke {
                    return Err(ApiError(403, "权限已撤销".into()));
                }
                fs::write(&path, "external").unwrap();
            }
            Ok(())
        });
        assert_eq!(result.unwrap_err().0, if revoke { 403 } else { 409 });
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            if revoke { "old" } else { "external" }
        );
        assert_eq!(fs::read_dir(&project.0).unwrap().count(), 1);
    }
}

#[test]
fn concurrent_saves_from_one_revision_have_a_single_winner() {
    let project = Project::new();
    let path = project.0.join("a");
    fs::write(&path, "old").unwrap();
    let first = project.change("a", "first");
    let second = project.change("a", "second");
    std::thread::scope(|scope| {
        let left = scope.spawn(|| project.save(&first));
        let right = scope.spawn(|| project.save(&second));
        let results = [left.join().unwrap(), right.join().unwrap()];
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert_eq!(results.into_iter().find_map(Result::err).unwrap().0, 409);
    });
    assert!(matches!(
        fs::read_to_string(&path).unwrap().as_str(),
        "first" | "second"
    ));
    assert_eq!(fs::read_dir(&project.0).unwrap().count(), 1);
}

#[test]
fn rejects_directories_links_hidden_metadata_and_read_only_writes() {
    let project = Project::new();
    let file = project.0.join("file");
    fs::write(&file, "original").unwrap();
    for dir in [".git", "nested/.nsh", ".private", "node_modules"] {
        fs::create_dir_all(project.0.join(dir)).unwrap();
        let name = format!("{dir}/config");
        fs::write(project.0.join(&name), "hidden").unwrap();
        assert!(project.read(&name).is_err());
    }
    for path in [
        "",
        "../file",
        "nested",
        "file:stream",
        "missing",
        "nested/../file",
    ] {
        assert!(project.read(path).is_err());
    }
    let request = project.change("file", "new");
    let permissions = file.metadata().unwrap().permissions();
    let mut readonly = permissions.clone();
    readonly.set_readonly(true);
    fs::set_permissions(&file, readonly).unwrap();
    let result = project.save(&request);
    fs::set_permissions(&file, permissions).unwrap();
    assert!(result.is_err());
    fs::hard_link(&file, project.0.join("alias")).unwrap();
    assert!(project.read("alias").is_err());
    assert!(project.save(&request).is_err());
    assert_eq!(fs::read_to_string(file).unwrap(), "original");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("nested", project.0.join("link")).unwrap();
        fs::write(project.0.join("nested/ok"), "safe").unwrap();
        assert!(project.read("link/ok").is_err());
    }
}

#[test]
fn validates_binary_signatures_utf8_and_size_after_encoding() {
    let project = Project::new();
    let path = project.0.join("a");
    for raw in [
        b"\xff".as_slice(),
        b"a\0b",
        b"%PDF-1",
        b"\xef\xbb\xbfGIF89a",
        b"\x01",
    ] {
        fs::write(&path, raw).unwrap();
        assert_eq!(project.read("a").unwrap_err().0, 415);
    }
    fs::write(&path, vec![b'a'; LIMIT + 1]).unwrap();
    assert_eq!(project.read("a").unwrap_err().0, 413);
    fs::write(&path, "\u{feff}a\r\n").unwrap();
    for text in ["a\0b", "GIF87a", "a\rb"] {
        assert!(project.save(&project.change("a", text)).is_err());
    }
    let over = "a".repeat(LIMIT - 4) + "\n";
    assert_eq!(
        project.save(&project.change("a", &over)).unwrap_err().0,
        413
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), "\u{feff}a\r\n");
    project.save(&project.change("a", &over[1..])).unwrap();
    assert_eq!(fs::metadata(path).unwrap().len(), LIMIT as u64);
    assert!(project.read("a").is_ok());
}
