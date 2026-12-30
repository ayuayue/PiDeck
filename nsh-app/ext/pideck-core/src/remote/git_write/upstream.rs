use super::*;
use std::{collections::VecDeque, sync::Mutex};

fn stale() -> ApiError {
    conflict("分支、上游或工作区已变化，请刷新并重新确认")
}

// The client receives only an expiring, single-use reference, never the configured URL.
struct Review {
    id: String,
    state: [u8; 32],
    issued: Instant,
}
static REVIEWS: Mutex<VecDeque<Review>> = Mutex::new(VecDeque::new());

fn issue(state: [u8; 32]) -> ApiResult<String> {
    let id = secret()?;
    let mut list = REVIEWS.lock().map_err(|_| stale())?;
    if list.len() >= 256 {
        list.pop_front();
    }
    list.push_back(Review {
        id: id.clone(),
        state,
        issued: Instant::now(),
    });
    Ok(id)
}

fn consume(body: &Value) -> ApiResult<[u8; 32]> {
    let args = body.as_object().ok_or_else(ApiError::bad)?;
    if body["confirm"] != true
        || args
            .keys()
            .any(|k| !matches!(k.as_str(), "projectId" | "snapshot" | "confirm"))
    {
        return Err(ApiError::bad());
    }
    let id = body["snapshot"].as_str().ok_or_else(ApiError::bad)?;
    let mut list = REVIEWS.lock().map_err(|_| stale())?;
    let pos = list.iter().position(|r| r.id == id).ok_or_else(stale)?;
    let review = list.remove(pos).ok_or_else(stale)?;
    if review.issued.elapsed() > Duration::from_secs(300) {
        return Err(stale());
    }
    Ok(review.state)
}

fn sensitive(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    [
        "://",
        "@",
        "password",
        "token",
        "secret",
        "api_key",
        "api-key",
        "apikey",
        "ssh:",
        "git:",
        ".git/",
        ".git ",
        "authorization:",
        "bearer ",
        "ghp_",
        "github_pat_",
        "glpat-",
        "private key",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
        || text.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

fn id(value: &str) -> ApiResult<&str> {
    if matches!(value.len(), 40 | 64) && value.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(value)
    } else {
        Err(stale())
    }
}

fn config(repo: &Git, key: &str) -> ApiResult<String> {
    match repo.query(&["config", "-z", "--get-all", key])? {
        (0, output) => output
            .strip_suffix('\0')
            .filter(|s| !s.contains(['\0', '\n', '\r']))
            .map(str::to_owned)
            .ok_or_else(unsupported),
        (1, _) => Ok(String::new()),
        _ => Err(unsupported()),
    }
}

struct Target {
    branch: String,
    head: String,
    remote: String,
    dest: String,
    tracking: String,
    tip: String,
    address: String,
}

impl Target {
    fn state(&self, root: &Path) -> [u8; 32] {
        let mut hash = Sha256::new().chain_update(root.as_os_str().as_encoded_bytes());
        for field in [
            &self.branch,
            &self.head,
            &self.remote,
            &self.dest,
            &self.tracking,
            &self.tip,
            &self.address,
        ] {
            hash.update([0]);
            hash.update(field.as_bytes());
        }
        hash.finalize().into()
    }

    // Only a single, conventional remote mapping can be reviewed unambiguously on the phone.
    fn resolve(repo: &Git, branch: &str, head: &str, upstream: &str) -> ApiResult<Self> {
        let remote = config(repo, &format!("branch.{branch}.remote"))?;
        let dest = config(repo, &format!("branch.{branch}.merge"))?;
        let name = dest.strip_prefix("refs/heads/").ok_or_else(unsupported)?;
        if remote.is_empty()
            || remote.starts_with(['-', '.'])
            || !remote
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            || sensitive(branch)
            || sensitive(upstream)
            || upstream != format!("{remote}/{name}")
        {
            return Err(unsupported());
        }
        let key = |field| config(repo, &format!("remote.{remote}.{field}"));
        let fetch = key("fetch")?;
        if fetch.trim_start_matches('+') != format!("refs/heads/*:refs/remotes/{remote}/*")
            || repo
                .query(&["config", "--get", &format!("remote.{remote}.mirror")])?
                .0
                != 1
            || !key("vcs")?.is_empty()
            || !key("uploadpack")?.is_empty()
            || !key("receivepack")?.is_empty()
        {
            return Err(unsupported());
        }
        let address = repo.git(&["remote", "get-url", "--all", &remote])?;
        #[cfg(not(test))]
        if !(address.starts_with("https://")
            || address.starts_with("ssh://")
            || (!address.contains("://")
                && address
                    .split_once(':')
                    .is_some_and(|(host, _)| host.len() > 1 && !host.contains(['/', '\\']))))
        {
            return Err(unsupported());
        }
        if address.lines().count() != 1
            || address.trim().is_empty()
            || address.starts_with('-')
            || repo.git(&["remote", "get-url", "--push", "--all", &remote])? != address
        {
            return Err(unsupported());
        }
        let tracking = format!("refs/remotes/{upstream}");
        let tip = repo.git(&["rev-parse", "--verify", &tracking])?;
        if repo.query(&["symbolic-ref", "-q", &tracking])?.0 != 1 {
            return Err(unsupported());
        }
        Ok(Self {
            branch: branch.into(),
            head: id(head)?.into(),
            remote,
            dest,
            tracking,
            tip: id(tip.trim())?.into(),
            address,
        })
    }
}

struct Status {
    branch: String,
    head: String,
    upstream: String,
    ahead: Option<usize>,
    behind: Option<usize>,
    clean: bool,
}

impl Status {
    fn read(repo: &Git) -> ApiResult<Self> {
        let data = repo.git(&[
            "status",
            "--porcelain=v2",
            "--branch",
            "--ahead-behind",
            "-z",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ])?;
        let mut fields = data.split_terminator('\0');
        let head = fields
            .next()
            .and_then(|s| s.strip_prefix("# branch.oid "))
            .ok_or_else(unsupported)?;
        let branch = fields
            .next()
            .and_then(|s| s.strip_prefix("# branch.head "))
            .ok_or_else(unsupported)?;
        let mut status = Self {
            branch: branch.into(),
            head: head.into(),
            upstream: String::new(),
            ahead: None,
            behind: None,
            clean: true,
        };
        for field in fields {
            if let Some(upstream) = field.strip_prefix("# branch.upstream ") {
                status.upstream = upstream.into();
            } else if let Some((ahead, behind)) = field
                .strip_prefix("# branch.ab +")
                .and_then(|s| s.split_once(" -"))
            {
                status.ahead = ahead.parse().ok();
                status.behind = behind.parse().ok();
            } else if !field.starts_with("# ") {
                status.clean = false;
                break;
            }
        }
        Ok(status)
    }

    fn target(&self, repo: &Git) -> ApiResult<Target> {
        if !self.clean
            || self.branch == "(detached)"
            || self.upstream.is_empty()
            || self.ahead.is_none()
            || self.behind.is_none()
        {
            return Err(stale());
        }
        Target::resolve(repo, &self.branch, &self.head, &self.upstream)
    }
}

fn transport(repo: &Git, args: &[&str]) -> ApiResult<String> {
    let mut cmd = command(repo.root);
    #[cfg(test)]
    cmd.env("GIT_ALLOW_PROTOCOL", "file");
    #[cfg(not(test))]
    cmd.env("GIT_ALLOW_PROTOCOL", "ssh:https");
    cmd.env("SSH_ASKPASS_REQUIRE", "never").args(args);
    match execute(cmd)? {
        (0, out) => Ok(out),
        _ => Err(conflict("同步失败，请在电脑上检查上游状态、连接和权限")),
    }
}

fn reviewed(root: &Path, state: [u8; 32]) -> ApiResult<(Git<'_>, Target)> {
    let repo = Git::open(root)?;
    let status = Status::read(&repo)?;
    let target = status.target(&repo)?;
    if target.state(root) != state
        || metadata(&root.join(".git/index.lock"))?.is_some()
        || !repo
            .git(&["for-each-ref", "--count=1", "refs/replace/"])?
            .is_empty()
        || !config(&repo, &format!("branch.{}.mergeOptions", target.branch))?.is_empty()
    {
        return Err(stale());
    }
    Ok((repo, target))
}

pub(super) fn apply(
    root: &Path,
    op: &str,
    body: &Value,
    authorize: impl Fn() -> ApiResult<()>,
) -> ApiResult<Value> {
    let state = consume(body)?;
    let (repo, mut target) = reviewed(root, state)?;
    authorize()?;
    if op == "gitPush" {
        // Pin the source OID even if another client commits during negotiation. Git still
        // performs its normal remote fast-forward check, without any force or lease option.
        repo.git(&["merge-base", "--is-ancestor", &target.tip, &target.head])
            .map_err(|_| stale())?;
        let actual = transport(
            &repo,
            &[
                "ls-remote",
                "--refs",
                "--exit-code",
                "--",
                &target.remote,
                &target.dest,
            ],
        )?;
        if actual.trim_end() != format!("{}\t{}", target.tip, target.dest) {
            return Err(stale());
        }
        authorize()?;
        let (repo, target) = reviewed(root, state)?;
        let spec = format!("{}:{}", target.head, target.dest);
        transport(
            &repo,
            &[
                "push",
                "--no-force",
                "--no-follow-tags",
                "--recurse-submodules=no",
                "--",
                &target.remote,
                &spec,
            ],
        )?;
    } else {
        // Fetch just this tracking ref. Recheck the review after network I/O, allowing only
        // that ref to have advanced. Merge the exact new OID, never a mutable FETCH_HEAD.
        let spec = format!("{}:{}", target.dest, target.tracking);
        transport(
            &repo,
            &[
                "fetch",
                "--no-tags",
                "--no-prune",
                "--no-recurse-submodules",
                "--no-write-fetch-head",
                "--refmap=",
                "--",
                &target.remote,
                &spec,
            ],
        )?;
        let fetched = repo.git(&["rev-parse", "--verify", &target.tracking])?;
        let tip = id(fetched.trim())?;
        repo.git(&["merge-base", "--is-ancestor", &target.tip, tip])
            .map_err(|_| stale())?;
        if repo
            .query(&["merge-base", "--is-ancestor", tip, &target.head])?
            .0
            == 0
        {
            return Ok(json!({"ok":true, "upToDate":true}));
        }
        repo.git(&["merge-base", "--is-ancestor", &target.head, tip])
            .map_err(|_| conflict("上游无法快进，请在电脑上检查分支历史"))?;
        target.tip = tip.into();
        authorize()?;
        let (repo, target) = reviewed(root, target.state(root))?;
        repo.git(&[
            "merge",
            "--ff-only",
            "--no-autostash",
            "--no-overwrite-ignore",
            "--no-squash",
            "--no-edit",
            "--",
            &target.tip,
        ])?;
    }
    Ok(json!({"ok":true}))
}

pub(super) fn info(repo: &Git) -> ApiResult<Value> {
    let status = Status::read(repo)?;
    let names = repo.git(&[
        "for-each-ref",
        "--count=101",
        "--format=%(refname:strip=2)",
        "refs/heads/",
    ])?;
    let branches: Vec<_> = names.lines().take(100).filter(|s| !sensitive(s)).collect();
    let snapshot = status
        .target(repo)
        .ok()
        .map(|t| issue(t.state(repo.root)))
        .transpose()?;
    Ok(json!({
        "branch": (status.branch != "(detached)" && !sensitive(&status.branch)).then_some(&status.branch),
        "head": id(&status.head).ok(), "clean":status.clean,
        "branches":branches, "truncated":names.lines().count() > branches.len(),
        "upstream": (!status.upstream.is_empty() && !sensitive(&status.upstream)).then_some(&status.upstream),
        "ahead":status.ahead, "behind":status.behind, "snapshot":snapshot,
    }))
}

pub(super) fn log(repo: &Git) -> ApiResult<Value> {
    if repo.query(&["rev-parse", "--verify", "-q", "HEAD"])?.0 == 1 {
        return Ok(json!({"commits":[], "truncated":false}));
    }
    let data = repo.git(&[
        "log",
        "--no-show-signature",
        "--no-color",
        "--no-notes",
        "-31",
        "-z",
        "--format=%H%x00%cs%x00%s",
        "HEAD",
        "--",
    ])?;
    let mut fields = data.split_terminator('\0');
    let mut commits = Vec::new();
    while let Some(hash) = fields.next() {
        if commits.len() == 30 {
            break;
        }
        let date = fields.next().ok_or_else(unsupported)?;
        let raw = fields.next().ok_or_else(unsupported)?;
        let subject = if sensitive(raw) {
            "已隐藏敏感摘要".into()
        } else {
            raw.chars().take(240).collect::<String>()
        };
        commits.push(json!({"id":id(hash)?,"date":date,"subject":subject}));
    }
    Ok(json!({"commits":commits,"truncated":fields.next().is_some()}))
}
