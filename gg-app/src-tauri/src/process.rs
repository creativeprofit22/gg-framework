//! Child process-tree termination and the startup orphan-sidecar sweep.

use crate::*;

pub(crate) fn lifecycle_message_at(event: &str, timestamp_ms: i64, details: &str) -> String {
    format!("lifecycle event={event} timestamp_ms={timestamp_ms} {details}")
}

pub(crate) fn lifecycle_message(event: &str, details: &str) -> String {
    lifecycle_message_at(event, current_unix_millis(), details)
}

pub(crate) fn install_panic_diagnostics() {
    let previous_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic_info| {
        let payload = panic_info
            .payload()
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| {
                panic_info
                    .payload()
                    .downcast_ref::<String>()
                    .map(String::as_str)
            })
            .unwrap_or("non-string panic payload");
        let location = panic_info
            .location()
            .map(|location| {
                format!(
                    "{}:{}:{}",
                    location.file(),
                    location.line(),
                    location.column()
                )
            })
            .unwrap_or_else(|| "unknown".to_string());
        let message = lifecycle_message(
            "shell_panic",
            &format!(
                "shell_pid={} location={location} payload={payload:?}",
                std::process::id()
            ),
        );
        log::error!("{message}");
        eprintln!("{message}");
        previous_hook(panic_info);
    }));
}

/// Gracefully terminate a sidecar child AND its entire process tree so MCP/LSP
/// children (spawned without `detached`, so they share the sidecar's process
/// group) die with it — no orphans on window-close/project-switch/quit.
///
/// On Unix the daemon is spawned as a process-group leader (see
/// `spawn_daemon`), so sending signals to `-pid` (negative pid =
/// the whole group) reaps every descendant in one shot. We SIGTERM the group so
/// the sidecar's SIGTERM handler can run `session.dispose()`, poll `try_wait()`
/// for up to ~3s, then SIGKILL the group and `wait()` to reap the direct child
/// (std `Child` never auto-reaps).
///
/// On Windows there is no process-group kill, so we tree-kill via
/// `taskkill /T /F` (kills the descendant tree), then `wait()` to reap.
pub(crate) fn terminate_child(mut child: Child, reason: &'static str) {
    let pid = child.id() as i32;
    log::info!(
        "{}",
        lifecycle_message(
            "daemon_termination_requested",
            &format!(
                "shell_pid={} daemon_pid={pid} reason={reason}",
                std::process::id()
            ),
        )
    );
    #[cfg(unix)]
    unsafe {
        // Negative pid = signal the entire process group. The sidecar is its
        // own group leader (pgid == sidecar pid), so this reaches every
        // non-detached descendant (MCP stdio children, LSP servers).
        libc::kill(-pid, libc::SIGTERM);
    }
    std::thread::spawn(move || {
        #[cfg(unix)]
        {
            for _ in 0..30 {
                if let Ok(Some(status)) = child.try_wait() {
                    log::info!(
                        "{}",
                        lifecycle_message(
                            "daemon_exit",
                            &format!(
                                "shell_pid={} daemon_pid={pid} reason={reason} status={status}",
                                std::process::id()
                            ),
                        )
                    );
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            // Grace period expired — force-kill the whole group.
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
        #[cfg(not(unix))]
        {
            // Tree-kill on Windows: /T kills the descendant tree, /F forces it.
            let _ = hide_console(&mut std::process::Command::new("taskkill"))
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            // Fall back to direct kill if taskkill is unavailable.
            let _ = child.kill();
        }
        match child.wait() {
            Ok(status) => log::info!(
                "{}",
                lifecycle_message(
                    "daemon_exit",
                    &format!(
                        "shell_pid={} daemon_pid={pid} reason={reason} status={status}",
                        std::process::id()
                    ),
                )
            ),
            Err(error) => log::error!(
                "{}",
                lifecycle_message(
                    "daemon_exit_wait_failed",
                    &format!(
                        "shell_pid={} daemon_pid={pid} reason={reason} error={error}",
                        std::process::id()
                    ),
                )
            ),
        }
    });
}

#[cfg(target_os = "windows")]
pub(crate) fn terminate_child_synchronously(mut child: Child, reason: &'static str) {
    let pid = child.id() as i32;
    log::info!(
        "{}",
        lifecycle_message(
            "daemon_termination_requested",
            &format!(
                "shell_pid={} daemon_pid={pid} reason={reason}",
                std::process::id()
            ),
        )
    );
    // Tree-kill on Windows: /T kills the descendant tree, /F forces it.
    let _ = hide_console(&mut std::process::Command::new("taskkill"))
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    // Fall back to direct kill if taskkill is unavailable.
    let _ = child.kill();
    match child.wait() {
        Ok(status) => log::info!(
            "{}",
            lifecycle_message(
                "daemon_exit",
                &format!(
                    "shell_pid={} daemon_pid={pid} reason={reason} status={status}",
                    std::process::id()
                ),
            )
        ),
        Err(error) => log::error!(
            "{}",
            lifecycle_message(
                "daemon_exit_wait_failed",
                &format!(
                    "shell_pid={} daemon_pid={pid} reason={reason} error={error}",
                    std::process::id()
                ),
            )
        ),
    }
}

// ── Startup orphan sweeper ─────────────────────────────────────────────────
// When the app is force-quit, crashes, or is killed during a dev run, the
// sidecar process tree (Node sidecar + MCP stdio children + LSP servers) is
// orphaned — reparented to init (pid 1) or an orphan-reaper. Rust only kills
// the direct sidecar PID, so children survive. Without a startup sweep these
// accumulate forever. We run once at the top of `.setup`, before new sidecars
// are spawned.
//
// Cross-platform: the pure classifier (`orphan_killset`) is OS-agnostic; only
// the process-table snapshot and the force-kill primitive differ between
// Unix (`ps` + `libc::kill`) and Windows (PowerShell CIM + `taskkill`).

/// One process row from the OS process table (pid, parent pid, process-group
/// id, full command). `pgid` is 0 on platforms without process groups
/// (Windows) — it's only consulted on Unix, where the sidecar is spawned as a
/// group leader (`process_group(0)`) so every non-detached descendant inherits
/// `pgid == sidecar_pid`. That inherited pgid survives the sidecar's death (the
/// children reparent to init but keep their group id), which is what lets the
/// sweep recognise a crashed sidecar's MCP/LSP children by lineage instead of
/// by a hardcoded name whitelist.
pub(crate) struct ProcInfo {
    pub(crate) pid: i32,
    pub(crate) ppid: i32,
    pub(crate) pgid: i32,
    pub(crate) command: String,
}

/// Command substring shared by bundled `app-sidecar.mjs` and dev
/// `app-sidecar.js`. The product-specific `--gg-app-identity=...` argument is
/// also required before an orphan can be attributed to this app identity.
pub(crate) const SIDECAR_COMMAND_PATTERNS: &[&str] = &["app-sidecar"];

pub(crate) const SIDECAR_IDENTITY_ARG_PREFIX: &str = "--gg-app-identity=";

pub(crate) fn sidecar_identity_arg(identifier: &str) -> String {
    format!("{SIDECAR_IDENTITY_ARG_PREFIX}{identifier}")
}

/// Assign every Tauri product identity its own sidecar log and PID ledger.
pub(crate) fn runtime_identity_slug(identifier: &str) -> String {
    let suffix = identifier
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() {
                ch.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_matches('-')
        .to_string();
    format!("gg-app-{suffix}")
}

pub(crate) fn sidecar_log_filename(identifier: &str) -> String {
    format!("{}-sidecar.log", runtime_identity_slug(identifier))
}

/// Pure classifier used by runtime identity-scoped orphan cleanup.
pub(crate) fn orphan_killset_for_identity(
    snapshot: &[ProcInfo],
    self_pid: i32,
    ledger_pgids: &HashSet<i32>,
    identity_arg: &str,
) -> Vec<i32> {
    let live_pids: HashSet<i32> = snapshot.iter().map(|p| p.pid).collect();
    let mut parent_children: HashMap<i32, Vec<i32>> = HashMap::new();
    for p in snapshot {
        parent_children.entry(p.ppid).or_default().push(p.pid);
    }

    let matches_sidecar = |cmd: &str| {
        cmd.contains(identity_arg)
            && SIDECAR_COMMAND_PATTERNS
                .iter()
                .any(|pattern| cmd.contains(pattern))
    };
    let parent_dead = |ppid: i32| ppid == 1 || !live_pids.contains(&ppid);

    let dead_leader_groups: HashSet<i32> = ledger_pgids
        .iter()
        .copied()
        .filter(|&group| group > 1 && !live_pids.contains(&group))
        .collect();

    let mut killset: HashSet<i32> = HashSet::new();
    for process in snapshot {
        if process.pid == self_pid {
            continue;
        }
        let orphaned_sidecar = matches_sidecar(&process.command) && parent_dead(process.ppid);
        let orphaned_group_member = process.pgid > 1 && dead_leader_groups.contains(&process.pgid);
        if orphaned_sidecar || orphaned_group_member {
            killset.insert(process.pid);
        }
    }

    let mut stack: Vec<i32> = killset.iter().copied().collect();
    while let Some(parent) = stack.pop() {
        if let Some(children) = parent_children.get(&parent) {
            for &child in children {
                if child != self_pid && killset.insert(child) {
                    stack.push(child);
                }
            }
        }
    }

    let mut result: Vec<i32> = killset.into_iter().collect();
    result.sort_unstable();
    result
}

/// Backward-compatible generic classifier for unit fixtures that predate the
/// product marker. Runtime cleanup always calls `orphan_killset_for_identity`
/// with the exact current Tauri identifier.
#[cfg(test)]
pub(crate) fn orphan_killset(
    snapshot: &[ProcInfo],
    self_pid: i32,
    ledger_pgids: &HashSet<i32>,
) -> Vec<i32> {
    orphan_killset_for_identity(snapshot, self_pid, ledger_pgids, "app-sidecar")
}

/// Pure parser for `ps -eo pid=,ppid=,pgid=,command=` output (one row per
/// line). Column padding (multiple spaces) is collapsed by `split_whitespace`.
/// Available on all platforms so the parsing can be unit-tested.
/// On Windows its only caller is `#[cfg(unix)]`, so outside tests it is dead
/// there; the allow is scoped to non-Unix so Unix builds still flag real rot.
#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) fn parse_ps_output(stdout: &str) -> Vec<ProcInfo> {
    stdout
        .lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let pid: i32 = parts.next()?.parse().ok()?;
            let ppid: i32 = parts.next()?.parse().ok()?;
            let pgid: i32 = parts.next()?.parse().ok()?;
            // The rest of the line is the full command (may contain spaces).
            // Pattern matching uses .contains(), so rejoining with single
            // spaces is fine.
            let command = parts.collect::<Vec<_>>().join(" ");
            Some(ProcInfo {
                pid,
                ppid,
                pgid,
                command,
            })
        })
        .collect()
}

/// Pure parser for PowerShell CIM output: one line per process as
/// `pid|ppid|command` (see `process_snapshot` on Windows). The command field
/// may contain `|` and spaces — `splitn(3, '|')` captures it verbatim.
/// Available on all platforms so the parsing can be unit-tested.
/// On Unix its only caller is `#[cfg(not(unix))]`, so outside tests it is dead
/// there; the allow is scoped to Unix so Windows builds still flag real rot.
#[cfg_attr(unix, allow(dead_code))]
pub(crate) fn parse_cim_output(stdout: &str) -> Vec<ProcInfo> {
    stdout
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() {
                return None;
            }
            // splitn(3, '|') — the command field may itself contain '|',
            // but only the first two fields matter and the third captures
            // everything else verbatim.
            let mut parts = line.splitn(3, '|');
            let pid: i32 = parts.next()?.trim().parse().ok()?;
            let ppid: i32 = parts.next()?.trim().parse().ok()?;
            let command = parts.next()?.trim().to_string();
            // Windows has no POSIX process groups; pgid is unused there (set to
            // 0 so the lineage rule in `orphan_killset`, which requires pgid > 1,
            // never fires — Windows relies on name + descendant matching).
            Some(ProcInfo {
                pid,
                ppid,
                pgid: 0,
                command,
            })
        })
        .collect()
}

/// Snapshot the OS process table into `ProcInfo` rows (pid, ppid, command).
/// Returns `None` if the process-listing command is unavailable — the sweep
/// then silently does nothing.
#[cfg(unix)]
pub(crate) fn process_snapshot() -> Option<Vec<ProcInfo>> {
    let output = Command::new("ps")
        .args(["-eo", "pid=,ppid=,pgid=,command="])
        .output()
        .ok()?;
    Some(parse_ps_output(&String::from_utf8_lossy(&output.stdout)))
}

/// Windows snapshot via PowerShell CIM — the modern replacement for the
/// deprecated `wmic`. Emits one line per process: `pid|ppid|command`, using
/// `|` as a field delimiter. CommandLine may be empty for kernel processes;
/// those won't match any pattern so they're harmless.
#[cfg(not(unix))]
pub(crate) fn process_snapshot() -> Option<Vec<ProcInfo>> {
    // Single-quoted '|' inside the script is a literal separator, not a pipe.
    // The script string uses Rust line continuations (\) so it reads as one
    // logical line of PowerShell.
    let script = "Get-CimInstance Win32_Process | ForEach-Object { \
        [string]$_.ProcessId + '|' + [string]$_.ParentProcessId + '|' + [string]$_.CommandLine \
    }";
    let output = hide_console(&mut Command::new("powershell"))
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output()
        .ok()?;
    Some(parse_cim_output(&String::from_utf8_lossy(&output.stdout)))
}

/// Force-kill a single PID (best-effort, errors ignored).
#[cfg(unix)]
pub(crate) fn force_kill_pid(pid: i32) {
    unsafe {
        let _ = libc::kill(pid, libc::SIGKILL);
    }
}

/// Force-kill a single PID via `taskkill /F` (no descendant tree walk needed —
/// the sweeper kills every orphan-tree member individually from the snapshot).
#[cfg(not(unix))]
pub(crate) fn force_kill_pid(pid: i32) {
    let _ = hide_console(&mut Command::new("taskkill"))
        .args(["/PID", &pid.to_string(), "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// Absolute path to this product identity's sidecar PID ledger.
pub(crate) fn sidecar_ledger_path(identifier: &str) -> PathBuf {
    agent_data_root(identifier).join(format!("{}-sidecars", runtime_identity_slug(identifier)))
}

pub(crate) fn read_sidecar_ledger(identifier: &str) -> HashSet<i32> {
    let Ok(contents) = std::fs::read_to_string(sidecar_ledger_path(identifier)) else {
        return HashSet::new();
    };
    contents
        .lines()
        .filter_map(|line| line.trim().parse::<i32>().ok())
        .filter(|&pid| pid > 1)
        .collect()
}

pub(crate) fn record_sidecar_pid(identifier: &str, pid: i32) {
    let path = sidecar_ledger_path(identifier);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    use std::io::Write;
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(file, "{pid}");
    }
}

pub(crate) fn prune_sidecar_ledger(identifier: &str, ledger: &HashSet<i32>, snapshot: &[ProcInfo]) {
    let live_pids: HashSet<i32> = snapshot.iter().map(|process| process.pid).collect();
    let keep: Vec<i32> = ledger
        .iter()
        .copied()
        .filter(|group| live_pids.contains(group))
        .collect();
    let path = sidecar_ledger_path(identifier);
    if keep.is_empty() {
        let _ = std::fs::remove_file(&path);
        return;
    }
    let body = keep
        .iter()
        .map(|pid| pid.to_string())
        .collect::<Vec<_>>()
        .join("\n");
    let _ = std::fs::write(&path, format!("{body}\n"));
}

// ── Background-command ledger ───────────────────────────────────────────────
// Background commands (the agent's `run_in_background`, a worktree's setup) run
// in their OWN process groups, so stopping a foreground command never takes
// them down. Whoever started them stops them on a clean exit. If that process
// is killed instead, they are in no sidecar group and match no name, so every
// owner keeps a small file under `~/.gg/bg/ledger` listing what it has running
// (gg-engine `process-manager.ts`), and the sweep stops what a dead owner left.

/// One owner's file: its pid and the background commands it had running.
#[derive(serde::Deserialize, Debug, Clone)]
pub(crate) struct BgLedger {
    pub(crate) owner: i32,
    #[serde(default)]
    pub(crate) processes: Vec<BgEntry>,
}

#[derive(serde::Deserialize, Debug, Clone)]
pub(crate) struct BgEntry {
    pub(crate) pid: i32,
    /// When the command was started, in Unix milliseconds.
    #[serde(rename = "startedAt")]
    pub(crate) started_at: i64,
}

/// How far a process's start time may sit from its ledger entry and still be
/// the same process: `ps` reports elapsed time in whole seconds.
const BG_START_TOLERANCE_MS: i64 = 5_000;

pub(crate) fn bg_ledger_dir() -> PathBuf {
    home_dir().join(".gg").join("bg").join("ledger")
}

/// Every readable ledger file with its path. A missing folder or a damaged
/// file is skipped: the sweep is best-effort.
pub(crate) fn read_bg_ledgers(dir: &Path) -> Vec<(PathBuf, BgLedger)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .filter_map(|path| {
            let text = std::fs::read_to_string(&path).ok()?;
            let ledger = serde_json::from_str::<BgLedger>(&text).ok()?;
            Some((path, ledger))
        })
        .collect()
}

/// Pure: is this ledger's owner gone? `dead_owners` names owners the caller
/// knows are dead (or is killing) even though they are still in the snapshot.
pub(crate) fn bg_owner_dead(snapshot: &[ProcInfo], owner: i32, dead_owners: &HashSet<i32>) -> bool {
    owner > 1 && (dead_owners.contains(&owner) || !snapshot.iter().any(|p| p.pid == owner))
}

/// Pure (no I/O beyond `started_ms`): the background commands to kill, each
/// with its process group and descendants.
///
/// A ledgered command is killed only when BOTH hold:
///
/// 1. **Its owner is dead** (`bg_owner_dead`). A live owner still manages its
///    own commands, and an unrelated process that recycled the owner's pid
///    makes it look alive, which only ever errs towards leaving things running.
/// 2. **The pid is still that command**, not a process that recycled the pid:
///    where a start time is available (Unix), it leads its own process group
///    and started within `BG_START_TOLERANCE_MS` of the ledger entry; where it
///    is not (Windows), its parent pid is still the dead owner's, which Windows
///    never rewrites.
pub(crate) fn bg_killset(
    snapshot: &[ProcInfo],
    self_pid: i32,
    ledgers: &[BgLedger],
    dead_owners: &HashSet<i32>,
    started_ms: &dyn Fn(i32) -> Option<i64>,
) -> Vec<i32> {
    let by_pid: HashMap<i32, &ProcInfo> = snapshot.iter().map(|p| (p.pid, p)).collect();
    let mut roots: HashSet<i32> = HashSet::new();
    for ledger in ledgers {
        if !bg_owner_dead(snapshot, ledger.owner, dead_owners) {
            continue;
        }
        for entry in &ledger.processes {
            if entry.pid <= 1 || entry.pid == self_pid {
                continue;
            }
            let Some(p) = by_pid.get(&entry.pid) else {
                continue;
            };
            let same_process = match started_ms(p.pid) {
                Some(ms) => {
                    (p.pgid == 0 || p.pgid == p.pid)
                        && (ms - entry.started_at).abs() <= BG_START_TOLERANCE_MS
                }
                None => p.ppid == ledger.owner,
            };
            if same_process {
                roots.insert(p.pid);
            }
        }
    }

    let mut killset: HashSet<i32> = roots.clone();
    let mut parent_children: HashMap<i32, Vec<i32>> = HashMap::new();
    for p in snapshot {
        parent_children.entry(p.ppid).or_default().push(p.pid);
        // The command's own group: a dev server and everything it started.
        if p.pgid > 1 && roots.contains(&p.pgid) && p.pid != self_pid {
            killset.insert(p.pid);
        }
    }
    let mut stack: Vec<i32> = killset.iter().copied().collect();
    while let Some(parent) = stack.pop() {
        for &child in parent_children.get(&parent).into_iter().flatten() {
            if child != self_pid && killset.insert(child) {
                stack.push(child);
            }
        }
    }
    let mut result: Vec<i32> = killset.into_iter().collect();
    result.sort_unstable();
    result
}

/// Pure parser for `ps -o etime=`: `[[dd-]hh:]mm:ss`, as seconds.
#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) fn parse_etime(text: &str) -> Option<i64> {
    let text = text.trim();
    let (days, clock) = match text.split_once('-') {
        Some((days, clock)) => (days.parse::<i64>().ok()?, clock),
        None => (0, text),
    };
    let parts: Vec<i64> = clock
        .split(':')
        .map(|part| part.parse::<i64>().ok())
        .collect::<Option<_>>()?;
    let (hours, minutes, seconds) = match parts[..] {
        [m, s] => (0, m, s),
        [h, m, s] => (h, m, s),
        _ => return None,
    };
    if days < 0 || hours < 0 || minutes < 0 || seconds < 0 {
        return None;
    }
    Some(((days * 24 + hours) * 60 + minutes) * 60 + seconds)
}

/// When a live process started, in Unix milliseconds (whole-second precision).
#[cfg(unix)]
pub(crate) fn process_started_ms(pid: i32) -> Option<i64> {
    let output = Command::new("ps")
        .args(["-o", "etime=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    let elapsed = parse_etime(&String::from_utf8_lossy(&output.stdout))?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis() as i64;
    Some(now - elapsed * 1000)
}

/// Windows has no cheap start time here; `bg_killset` checks the parent pid.
#[cfg(not(unix))]
pub(crate) fn process_started_ms(_pid: i32) -> Option<i64> {
    None
}

/// Stop the background commands of owners that died without stopping them, and
/// drop those owners' ledger files. `dead_owners`: see `bg_owner_dead`.
fn sweep_orphan_background(
    dir: &Path,
    snapshot: &[ProcInfo],
    self_pid: i32,
    dead_owners: &HashSet<i32>,
) {
    let files = read_bg_ledgers(dir);
    if files.is_empty() {
        return;
    }
    let ledgers: Vec<BgLedger> = files.iter().map(|(_, ledger)| ledger.clone()).collect();
    let killset = bg_killset(
        snapshot,
        self_pid,
        &ledgers,
        dead_owners,
        &process_started_ms,
    );
    for pid in &killset {
        let cmd = snapshot
            .iter()
            .find(|p| &p.pid == pid)
            .map(|p| p.command.as_str())
            .unwrap_or("?");
        log::info!("orphan sweep: killing leftover background pid {pid}: {cmd}");
        force_kill_pid(*pid);
    }
    for (path, ledger) in &files {
        if bg_owner_dead(snapshot, ledger.owner, dead_owners) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Snapshot the process table, classify orphaned sidecar trees and leftover
/// background commands, and force-kill each. Best-effort + logged; never
/// panics. Runs at startup before any sidecar is spawned, and when the daemon
/// dies: `dead_daemon` is then its pid, known dead even if a snapshot taken
/// this instant still lists it.
/// Only orphaned sidecar trees carrying this exact product identity are swept.
pub(crate) fn sweep_orphan_sidecars(identifier: &str, dead_daemon: Option<i32>) {
    let Some(snapshot) = process_snapshot() else {
        log::warn!("orphan sweep: process listing unavailable, skipping");
        return;
    };
    let self_pid = std::process::id() as i32;
    let ledger = read_sidecar_ledger(identifier);
    let identity_arg = sidecar_identity_arg(identifier);
    let killset = orphan_killset_for_identity(&snapshot, self_pid, &ledger, &identity_arg);
    if killset.is_empty() {
        log::info!("orphan sweep: no stale sidecars found for {identifier}");
    } else {
        log::info!(
            "orphan sweep: killing {} stale process(es) for {identifier}",
            killset.len()
        );
    }
    for pid in &killset {
        let command = snapshot
            .iter()
            .find(|process| &process.pid == pid)
            .map(|process| process.command.as_str())
            .unwrap_or("?");
        log::info!("orphan sweep: killing pid {pid}: {command}");
        force_kill_pid(*pid);
    }
    // A sidecar being killed here is as good as dead: its commands go too.
    let mut dead_owners: HashSet<i32> = killset.iter().copied().collect();
    dead_owners.extend(dead_daemon);
    sweep_orphan_background(&bg_ledger_dir(), &snapshot, self_pid, &dead_owners);
    prune_sidecar_ledger(identifier, &ledger, &snapshot);
}

// ── Opening URLs/paths in the user's default app ────────────────────────────
//
// tauri-plugin-opener (via the `open` crate's `that_detached`) double-forks on
// Unix: the child it spawns exits at once and is never `wait()`ed, so every
// link the app opened left a `<defunct>` process under the app until quit.
// Here the launcher (`open` on macOS, `xdg-open` & co. elsewhere) is spawned
// in its own process group and reaped on a background thread instead.

/// Spawn `cmd` with no stdio in its own process group and reap it in the
/// background, so it never lingers as a zombie. Returns the child's pid.
#[cfg(unix)]
pub(crate) fn spawn_reaped(mut cmd: Command) -> std::io::Result<u32> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // Its own group: a Ctrl-C/SIGHUP aimed at the app (dev terminal) must
        // not take down a browser that `xdg-open` runs in the foreground.
        .process_group(0);
    let mut child = cmd.spawn()?;
    let pid = child.id();
    std::thread::Builder::new()
        .name("reap-launcher".into())
        .spawn(move || {
            let _ = child.wait();
        })?;
    Ok(pid)
}

/// Schemes `open_url` hands to the OS, matching the opener plugin's default
/// scope. Anything else (`file:`, `javascript:`, custom app schemes) is refused
/// so the webview can't turn this into a local-file or app launcher.
pub(crate) fn is_openable_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    ["https://", "http://", "mailto:", "tel:"]
        .iter()
        .any(|scheme| lower.starts_with(scheme))
}

/// Open a URL or an existing path with the OS default handler.
pub(crate) fn open_with_default(target: &str) -> Result<(), String> {
    #[cfg(unix)]
    {
        // The `open` crate's launcher list, tried in order — the same ones
        // the opener plugin uses, minus its zombie-leaving detach.
        let mut last_error = None;
        for cmd in open::commands(target) {
            match spawn_reaped(cmd) {
                Ok(_) => return Ok(()),
                Err(e) => last_error = Some(e),
            }
        }
        Err(last_error
            .map(|e| e.to_string())
            .unwrap_or_else(|| "no launcher available".into()))
    }
    #[cfg(not(unix))]
    {
        if let Some(env) = dev_smoke_browser_env() {
            let mut cmd = Command::new("rundll32.exe");
            cmd.arg("url.dll,FileProtocolHandler").arg(target).envs(env);
            hide_console(&mut cmd);
            let mut child = cmd.spawn().map_err(|e| e.to_string())?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(());
        }
        // Windows opens through ShellExecuteW: no child process, no zombie.
        tauri_plugin_opener::open_url(target, None::<&str>).map_err(|e| e.to_string())
    }
}

// Local Fork: the dev-app launch moves USERPROFILE/APPDATA/LOCALAPPDATA into a
// throwaway profile, so a browser started from it opened a second, empty Chrome.
// Opened links get the user's real profile back (HOMEDRIVE/HOMEPATH stay real).
#[cfg_attr(unix, allow(dead_code))]
pub(crate) fn real_profile_browser_env(
    enabled: bool,
    explicit: Option<&str>,
    home_drive: Option<&str>,
    home_path: Option<&str>,
    current_profile: Option<&str>,
) -> Option<Vec<(&'static str, String)>> {
    if !enabled {
        return None;
    }
    let real = match explicit.filter(|value| !value.trim().is_empty()) {
        Some(value) => value.trim().trim_end_matches(['\\', '/']).to_string(),
        None => {
            let drive = home_drive.filter(|value| !value.is_empty())?;
            let path = home_path.filter(|value| !value.is_empty())?;
            format!("{drive}{}", path.trim_end_matches(['\\', '/']))
        }
    };
    if !Path::new(&real).is_absolute() {
        return None;
    }
    let same = current_profile
        .map(|current| {
            current
                .trim_end_matches(['\\', '/'])
                .eq_ignore_ascii_case(&real)
        })
        .unwrap_or(false);
    if same {
        return None;
    }
    let local = format!("{real}\\AppData\\Local");
    Some(vec![
        ("USERPROFILE", real.clone()),
        ("HOME", real.clone()),
        ("APPDATA", format!("{real}\\AppData\\Roaming")),
        ("TEMP", format!("{local}\\Temp")),
        ("TMP", format!("{local}\\Temp")),
        ("LOCALAPPDATA", local),
    ])
}

#[cfg(not(unix))]
fn dev_smoke_browser_env() -> Option<Vec<(&'static str, String)>> {
    let var = |name: &str| std::env::var(name).ok();
    real_profile_browser_env(
        cfg!(debug_assertions) && phase25_dev_fixture_enabled(),
        var("GG_DEV_APP_REAL_USERPROFILE").as_deref(),
        var("HOMEDRIVE").as_deref(),
        var("HOMEPATH").as_deref(),
        var("USERPROFILE").as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_url_accepts_only_web_mail_and_phone_schemes() {
        assert!(is_openable_url("https://github.com/o/r/pulls"));
        assert!(is_openable_url("HTTP://example.com"));
        assert!(is_openable_url("mailto:someone@example.com"));
        assert!(is_openable_url("tel:+15550100"));
        assert!(!is_openable_url("file:///etc/passwd"));
        assert!(!is_openable_url("javascript:alert(1)"));
        assert!(!is_openable_url("/Applications/Calculator.app"));
        assert!(!is_openable_url("vscode://file/x"));
    }

    #[cfg(windows)]
    #[test]
    fn dev_smoke_links_open_in_the_real_profile_browser() {
        let isolated = Some(r"C:\Temp\gg-dev-app-1\home");
        let env =
            real_profile_browser_env(true, None, Some("C:"), Some(r"\Users\Ken Kai\"), isolated)
                .expect("isolated dev profile gets the real one back");
        let get = |key: &str| env.iter().find(|(k, _)| *k == key).map(|(_, v)| v.as_str());
        assert_eq!(get("USERPROFILE"), Some(r"C:\Users\Ken Kai"));
        assert_eq!(get("LOCALAPPDATA"), Some(r"C:\Users\Ken Kai\AppData\Local"));
        assert_eq!(get("APPDATA"), Some(r"C:\Users\Ken Kai\AppData\Roaming"));
        assert_eq!(get("TEMP"), Some(r"C:\Users\Ken Kai\AppData\Local\Temp"));

        let explicit =
            real_profile_browser_env(true, Some(r"D:\Profiles\ken"), None, None, isolated)
                .expect("explicit profile wins");
        assert!(explicit.contains(&("USERPROFILE", r"D:\Profiles\ken".to_string())));

        // Normal app runs, an unchanged profile, or nothing to go on: the OS default opener.
        assert!(
            real_profile_browser_env(false, None, Some("C:"), Some(r"\Users\k"), isolated)
                .is_none()
        );
        assert!(real_profile_browser_env(
            true,
            None,
            Some("C:"),
            Some(r"\Users\k"),
            Some(r"c:\users\K\")
        )
        .is_none());
        assert!(real_profile_browser_env(true, None, None, None, isolated).is_none());
    }

    /// Regression: opening a link must not leave a `<defunct>` child behind.
    /// Checked through `ps`, which lists a zombie (state `Z`) until it is
    /// reaped; `kill(pid, 0)` can't tell (macOS answers ESRCH for zombies).
    #[cfg(unix)]
    #[test]
    fn spawn_reaped_leaves_no_zombie() {
        let pid = spawn_reaped(Command::new("true")).expect("spawn `true`");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            let out = Command::new("ps")
                .args(["-o", "stat=", "-p", &pid.to_string()])
                .output()
                .expect("run ps");
            if String::from_utf8_lossy(&out.stdout).trim().is_empty() {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "launcher pid {pid} was never reaped (zombie)"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_termination_waits_until_the_daemon_is_reaped() {
        let child = hide_console(&mut Command::new("cmd"))
            .args(["/C", "ping -n 30 127.0.0.1 >NUL"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn test daemon");
        let pid = child.id() as i32;
        let started = std::time::Instant::now();

        terminate_child_synchronously(child, "test");

        assert!(
            started.elapsed() < std::time::Duration::from_secs(10),
            "termination should not wait for the child to exit naturally"
        );
        let tasklist = hide_console(&mut Command::new("tasklist"))
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .output()
            .expect("query test daemon status");
        let output = String::from_utf8_lossy(&tasklist.stdout);
        assert!(
            !output.contains(&format!("\"{pid}\"")),
            "daemon {pid} was still alive after synchronous termination: {output}"
        );
    }

    #[test]
    fn lifecycle_diagnostic_includes_event_timestamp_and_process_details() {
        let message = lifecycle_message_at(
            "daemon_exit",
            1_754_333_456_789,
            "shell_pid=42 daemon_pid=99 reason=tauri_exit_requested status=exit code: 0",
        );

        assert_eq!(
            message,
            "lifecycle event=daemon_exit timestamp_ms=1754333456789 shell_pid=42 daemon_pid=99 reason=tauri_exit_requested status=exit code: 0"
        );
    }

    // ── orphan_killset classifier tests ──────────────────────────────────────

    /// Helper: build a ProcInfo row whose process group is itself (a group
    /// leader / a process not tracked by lineage). Good enough for the
    /// name+descendant cases; use `proc_g` to set an explicit pgid.
    fn proc(pid: i32, ppid: i32, command: &str) -> ProcInfo {
        proc_g(pid, ppid, pid, command)
    }

    /// Helper: build a ProcInfo row with an explicit process-group id — used to
    /// model MCP/LSP children that inherited a (now-dead) sidecar's pgid.
    fn proc_g(pid: i32, ppid: i32, pgid: i32, command: &str) -> ProcInfo {
        ProcInfo {
            pid,
            ppid,
            pgid,
            command: command.to_string(),
        }
    }

    /// The empty ledger — for tests that exercise only name + descendant rules.
    fn no_ledger() -> HashSet<i32> {
        HashSet::new()
    }

    /// A ledger containing the given sidecar pgids.
    fn ledger(pgids: &[i32]) -> HashSet<i32> {
        pgids.iter().copied().collect()
    }

    #[test]
    fn runtime_identity_files_are_product_scoped() {
        assert_eq!(
            runtime_identity_slug("com.ggcoder.app"),
            "gg-app-com-ggcoder-app"
        );
        assert_eq!(
            runtime_identity_slug("com.ggcoder.local-fork"),
            "gg-app-com-ggcoder-local-fork"
        );
        assert_eq!(
            sidecar_log_filename("com.ggcoder.app"),
            "gg-app-com-ggcoder-app-sidecar.log"
        );
        assert_eq!(
            sidecar_log_filename("com.ggcoder.local-fork"),
            "gg-app-com-ggcoder-local-fork-sidecar.log"
        );
        assert_eq!(
            sidecar_ledger_path(PRODUCTION_APP_IDENTIFIER),
            home_dir()
                .join(".gg")
                .join("gg-app-com-ggcoder-app-sidecars")
        );
        assert_eq!(
            sidecar_ledger_path("com.ggcoder.local-fork"),
            home_dir()
                .join(".gg")
                .join("identities")
                .join("com.ggcoder.local-fork")
                .join("gg-app-com-ggcoder-local-fork-sidecars")
        );
    }

    #[test]
    fn orphan_sweep_only_matches_requested_product_identity() {
        let production_arg = sidecar_identity_arg("com.ggcoder.app");
        let local_arg = sidecar_identity_arg("com.ggcoder.local-fork");
        let snapshot = vec![
            proc(500, 1, &format!("node app-sidecar.mjs {production_arg}")),
            proc(600, 1, &format!("node app-sidecar.mjs {local_arg}")),
        ];

        assert_eq!(
            orphan_killset_for_identity(&snapshot, 100, &no_ledger(), &production_arg),
            vec![500]
        );
        assert_eq!(
            orphan_killset_for_identity(&snapshot, 100, &no_ledger(), &local_arg),
            vec![600]
        );
    }

    #[test]
    fn orphan_sidecar_with_ppid_1_is_killed() {
        // A sidecar reparented to init is an orphan (matched by our own name).
        let snap = vec![proc(500, 1, "node /app/sidecar/app-sidecar.mjs")];
        let ks = orphan_killset(&snap, 100, &no_ledger());
        assert_eq!(ks, vec![500]);
    }

    #[test]
    fn live_sidecar_with_alive_parent_is_excluded() {
        // The current gg-app (pid 100) is the parent of a live sidecar (pid 200).
        let snap = vec![
            proc(100, 1, "/Applications/GG Coder.app/Contents/MacOS/gg-app"),
            proc(200, 100, "ggnode app-sidecar.mjs"),
        ];
        let ks = orphan_killset(&snap, 100, &no_ledger());
        assert!(ks.is_empty(), "live sidecar must not be killed: {ks:?}");
    }

    #[test]
    fn orphan_sidecar_with_dead_parent_not_in_snapshot() {
        // Parent pid 999 is absent from the snapshot and ≠ 1 → dead → orphan.
        let snap = vec![proc(300, 999, "node app-sidecar.js")];
        let ks = orphan_killset(&snap, 100, &no_ledger());
        assert!(ks.contains(&300));
    }

    #[test]
    fn reparented_mcp_child_killed_by_group_lineage() {
        // THE crash case: the sidecar (pgid 500) is long gone; its MCP child
        // reparented to init (ppid 1) but kept pgid 500. The command is an
        // arbitrary user-added MCP name we've never heard of. With 500 in the
        // ledger and no live pid==500, lineage kills it — no name whitelist.
        let snap = vec![proc_g(701, 1, 500, "node some-random-user-mcp-server")];
        let ks = orphan_killset(&snap, 100, &ledger(&[500]));
        assert_eq!(ks, vec![701]);
    }

    #[test]
    fn reparented_mcp_child_spared_when_group_leader_alive() {
        // Same shape, but a process with pid==500 is still alive (a live sidecar,
        // or a recycled pid). The group is NOT dead → its members are left alone.
        // The live app (pid 100, self) is in the snapshot so the sidecar's parent
        // reads as alive too.
        let snap = vec![
            proc(100, 1, "gg-app"),
            proc(500, 100, "ggnode app-sidecar.mjs"),
            proc_g(701, 500, 500, "node some-user-mcp-server"),
        ];
        let ks = orphan_killset(&snap, 100, &ledger(&[500]));
        assert!(ks.is_empty(), "live-group members must be spared: {ks:?}");
    }

    #[test]
    fn unledgered_group_is_not_killed_by_lineage() {
        // A reparented process whose pgid is NOT in the ledger is none of our
        // business — lineage only fires for groups we recorded spawning.
        let snap = vec![proc_g(701, 1, 900, "node some-user-mcp-server")];
        let ks = orphan_killset(&snap, 100, &ledger(&[500]));
        assert!(ks.is_empty(), "unledgered group must be spared: {ks:?}");
    }

    #[test]
    fn orphan_descendant_tree_is_collected() {
        // sidecar(500, orphaned) → npm exec(501) → node some-mcp-server(502).
        // Children still linked to the in-snapshot dead sidecar are caught by
        // the descendant walk regardless of their names.
        let snap = vec![
            proc(500, 1, "node app-sidecar.js"),
            proc(501, 500, "npm exec @scope/some-mcp-server"),
            proc(502, 501, "node some-mcp-server"),
        ];
        let ks = orphan_killset(&snap, 100, &no_ledger());
        assert!(ks.contains(&500));
        assert!(ks.contains(&501));
        assert!(ks.contains(&502));
        assert_eq!(ks.len(), 3);
    }

    #[test]
    fn current_app_pid_never_killed() {
        // Even if self somehow matches a pattern and has a dead parent, exclude it.
        let snap = vec![proc(100, 1, "node app-sidecar.js")];
        let ks = orphan_killset(&snap, 100, &no_ledger());
        assert!(ks.is_empty(), "self pid must never be in killset: {ks:?}");
    }

    #[test]
    fn unrelated_node_with_dead_parent_excluded() {
        // A vite process with a dead parent, no matching name, no ledgered group
        // → excluded.
        let snap = vec![proc(800, 1, "node vite")];
        let ks = orphan_killset(&snap, 100, &ledger(&[500]));
        assert!(
            ks.is_empty(),
            "non-matching process must not be killed: {ks:?}"
        );
    }

    #[test]
    fn dedup_when_descendant_also_matches_lineage() {
        // sidecar(500, orphaned) → MCP child(501) sharing pgid 500. 501 is both a
        // descendant AND a lineage member. It must appear exactly once.
        let snap = vec![
            proc_g(500, 1, 500, "node app-sidecar.js"),
            proc_g(501, 500, 500, "node some-user-mcp-server"),
        ];
        let ks = orphan_killset(&snap, 100, &ledger(&[500]));
        let count_501 = ks.iter().filter(|&&p| p == 501).count();
        assert_eq!(count_501, 1, "pid 501 must appear exactly once: {ks:?}");
        assert_eq!(ks.len(), 2);
    }

    #[test]
    fn multi_instance_concurrent_dev_runs_safe() {
        // Two gg-app instances each with their own live sidecar. Both sidecar
        // pgids are ledgered, but both leaders are alive → neither is swept.
        let snap = vec![
            proc(100, 1, "gg-app"),
            proc_g(200, 100, 200, "node app-sidecar.js"),
            proc(300, 1, "gg-app"),
            proc_g(400, 300, 400, "node app-sidecar.js"),
        ];
        let led = ledger(&[200, 400]);
        // Instance 1 sweeps.
        assert!(orphan_killset(&snap, 100, &led).is_empty());
        // Instance 2 sweeps.
        assert!(orphan_killset(&snap, 300, &led).is_empty());
    }

    // ── Output parser tests (cross-platform) ────────────────────────────────
    // These verify the parsing of real OS process-listing output so the Windows
    // CIM path is exercised on macOS (where the Windows snapshot command can't
    // run, but the parser can).

    #[test]
    fn parse_ps_handles_column_padding_and_spaces_in_command() {
        // Real `ps -eo pid=,ppid=,pgid=,command=` output: multiple spaces
        // between fields. Columns are pid, ppid, pgid, then the command.
        let raw = "    1     0     1 /sbin/launchd\n\
                   11541     1 11541 /Applications/GG Coder.app/Contents/MacOS/gg-app\n\
                   11553 11541 11553 /Applications/GG Coder.app/Contents/MacOS/ggnode app-sidecar.mjs";
        let rows = parse_ps_output(raw);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].pid, 1);
        assert_eq!(rows[0].ppid, 0);
        assert_eq!(rows[0].pgid, 1);
        assert_eq!(rows[0].command, "/sbin/launchd");
        // The sidecar is its own group leader (pgid == pid).
        assert_eq!(rows[2].pgid, 11553);
        // Command with spaces is rejoined correctly.
        assert!(rows[2].command.contains("app-sidecar.mjs"));
        assert!(rows[2].command.contains("ggnode"));
    }

    #[test]
    fn parse_ps_skips_unparseable_lines() {
        let raw = "pid ppid pgid command\n\
                   abc def ghi not-a-number\n\
                   42 1 42 node";
        let rows = parse_ps_output(raw);
        // Header + garbage lines are skipped; only the valid row survives.
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].pid, 42);
        assert_eq!(rows[0].pgid, 42);
    }

    #[test]
    fn parse_cim_handles_pipe_delimited_output() {
        // Real PowerShell CIM output: pid|ppid|CommandLine.
        let raw = "4|0|\n\
                   5204|5200|C:\\Program Files\\nodejs\\node.exe app-sidecar.mjs\n\
                   5300|5204|C:\\Program Files\\nodejs\\node.exe some-mcp-server";
        let rows = parse_cim_output(raw);
        assert_eq!(rows.len(), 3);
        // Kernel process with empty CommandLine.
        assert_eq!(rows[0].pid, 4);
        assert_eq!(rows[0].ppid, 0);
        assert_eq!(rows[0].command, "");
        // Sidecar with full path.
        assert!(rows[1].command.contains("app-sidecar.mjs"));
        // MCP grandchild.
        assert_eq!(rows[2].ppid, 5204);
        assert!(rows[2].command.contains("some-mcp-server"));
    }

    #[test]
    fn parse_cim_command_with_pipe_is_preserved() {
        // A command line containing a pipe character must not be split further.
        let raw = "100|1|cmd /c echo hi | findstr foo";
        let rows = parse_cim_output(raw);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].pid, 100);
        assert_eq!(rows[0].ppid, 1);
        // The third field captures everything after the second '|'.
        assert_eq!(rows[0].command, "cmd /c echo hi | findstr foo");
    }

    #[test]
    fn parse_cim_skips_blank_and_garbage_lines() {
        let raw = "\n\
                   \r\n\
                   abc|def|garbage\n\
                   42|1|node app-sidecar.mjs";
        let rows = parse_cim_output(raw);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].pid, 42);
    }

    #[test]
    fn full_windows_sweep_pipeline() {
        // End-to-end: CIM output → parse → classify → killset. Simulates a
        // Windows machine where a previous gg-app instance was force-quit,
        // orphaning its sidecar tree (parent PIDs absent from the snapshot).
        let raw = "4|0|\n\
                   1000|4|C:\\Windows\\System32\\cmd.exe\n\
                   5000|9999|C:\\nodejs\\node.exe app-sidecar.mjs\n\
                   5001|5000|C:\\nodejs\\node.exe some-mcp-server\n\
                   6000|4|C:\\Program Files\\GG Coder\\gg-app.exe\n\
                   6001|6000|C:\\nodejs\\node.exe app-sidecar.mjs";
        let snapshot = parse_cim_output(raw);
        assert_eq!(snapshot.len(), 6);
        // Self = the new gg-app (pid 6000). Its sidecar (6001) has a live parent.
        // Windows has no pgid (all 0), so classification relies on the sidecar
        // name (5000) + descendant walk (5001) — ledger is irrelevant here.
        let killset = orphan_killset(&snapshot, 6000, &no_ledger());
        // Orphaned sidecar (5000, parent 9999 dead) + its MCP child (5001).
        assert!(killset.contains(&5000));
        assert!(killset.contains(&5001));
        // Live sidecar (6001) must NOT be killed.
        assert!(!killset.contains(&6001));
        assert_eq!(killset.len(), 2);
    }

    // ── bg_killset: leftover background commands ─────────────────────────────

    const T0: i64 = 1_800_000_000_000;

    fn bg_ledger(owner: i32, entries: &[(i32, i64)]) -> BgLedger {
        BgLedger {
            owner,
            processes: entries
                .iter()
                .map(|&(pid, started_at)| BgEntry { pid, started_at })
                .collect(),
        }
    }

    /// Start times for the given pids; any other pid has none (as on Windows).
    fn starts(pairs: &[(i32, i64)]) -> impl Fn(i32) -> Option<i64> {
        let map: HashMap<i32, i64> = pairs.iter().copied().collect();
        move |pid| map.get(&pid).copied()
    }

    fn none_dead() -> HashSet<i32> {
        HashSet::new()
    }

    #[test]
    fn a_dead_daemons_background_commands_are_killed_with_their_groups() {
        // Daemon 500 was SIGKILLed. Its dev server (700) leads its own group,
        // with a child in the group (701) and one that left it (702 under 701).
        let snap = vec![
            proc(100, 1, "gg-app"),
            proc(700, 1, "bash -c pnpm dev"),
            proc_g(701, 700, 700, "node vite"),
            proc_g(702, 701, 702, "esbuild --service"),
            proc(900, 1, "unrelated daemon"),
        ];
        let ledgers = [bg_ledger(500, &[(700, T0)])];
        let ks = bg_killset(
            &snap,
            100,
            &ledgers,
            &none_dead(),
            &starts(&[(700, T0 + 900)]),
        );
        assert_eq!(ks, vec![700, 701, 702]);
    }

    #[test]
    fn a_live_owners_commands_are_left_alone() {
        // Owner 500 (a running daemon, or a CLI in a terminal) is alive.
        let snap = vec![
            proc(100, 1, "gg-app"),
            proc(500, 100, "ggnode app-sidecar.mjs"),
            proc(700, 500, "bash -c pnpm dev"),
        ];
        let ledgers = [bg_ledger(500, &[(700, T0)])];
        let ks = bg_killset(&snap, 100, &ledgers, &none_dead(), &starts(&[(700, T0)]));
        assert!(ks.is_empty());
    }

    #[test]
    fn a_recycled_pid_is_never_killed() {
        // The command exited after its owner died; pid 700 now belongs to a
        // process that started an hour later and looks just like a daemon.
        let snap = vec![proc(100, 1, "gg-app"), proc(700, 1, "postgres")];
        let ledgers = [bg_ledger(500, &[(700, T0)])];
        let ks = bg_killset(
            &snap,
            100,
            &ledgers,
            &none_dead(),
            &starts(&[(700, T0 + 3_600_000)]),
        );
        assert!(ks.is_empty());
    }

    #[test]
    fn a_pid_that_no_longer_leads_its_group_is_not_the_command() {
        // Same start second, but 700 now sits in someone else's group.
        let snap = vec![proc(100, 1, "gg-app"), proc_g(700, 1, 650, "worker")];
        let ledgers = [bg_ledger(500, &[(700, T0)])];
        let ks = bg_killset(&snap, 100, &ledgers, &none_dead(), &starts(&[(700, T0)]));
        assert!(ks.is_empty());
    }

    #[test]
    fn a_daemon_known_dead_counts_as_dead_while_still_listed() {
        // The crash handler runs the instant the daemon dies: a snapshot can
        // still list it, and its commands still name it as their parent.
        let snap = vec![
            proc(100, 1, "gg-app"),
            proc(500, 100, "ggnode app-sidecar.mjs"),
            proc(700, 500, "bash -c pnpm dev"),
        ];
        let ledgers = [bg_ledger(500, &[(700, T0)])];
        let dead: HashSet<i32> = [500].into_iter().collect();
        let ks = bg_killset(&snap, 100, &ledgers, &dead, &starts(&[(700, T0)]));
        assert_eq!(ks, vec![700]);
    }

    #[test]
    fn without_start_times_the_parent_link_identifies_the_command() {
        // Windows: no process groups (pgid 0), no start time, and a dead
        // parent's pid stays on its children.
        let win = |pid, ppid, command: &str| proc_g(pid, ppid, 0, command);
        let snap = vec![
            win(100, 4, "gg-app.exe"),
            win(700, 500, "bash.exe -c pnpm dev"),
            win(701, 700, "node.exe vite"),
            // Recycled: pid 710 is ledgered too, but its parent is not 500.
            win(710, 4, "svchost.exe"),
        ];
        let ledgers = [bg_ledger(500, &[(700, T0), (710, T0)])];
        let ks = bg_killset(&snap, 100, &ledgers, &none_dead(), &starts(&[]));
        assert_eq!(ks, vec![700, 701]);
    }

    #[test]
    fn the_app_itself_is_never_in_the_killset() {
        // A ledger naming our own pid, or a group that contains us.
        let snap = vec![proc(100, 1, "gg-app"), proc(700, 1, "bash -c pnpm dev")];
        let ledgers = [bg_ledger(500, &[(100, T0), (700, T0)])];
        let ks = bg_killset(
            &snap,
            100,
            &ledgers,
            &none_dead(),
            &starts(&[(100, T0), (700, T0)]),
        );
        assert_eq!(ks, vec![700]);
    }

    #[test]
    fn etime_parses_every_shape_ps_prints() {
        assert_eq!(parse_etime("00:07"), Some(7));
        assert_eq!(parse_etime("   12:34\n"), Some(754));
        assert_eq!(parse_etime("01:02:03"), Some(3723));
        assert_eq!(parse_etime("2-01:02:03"), Some(2 * 86_400 + 3723));
        assert_eq!(parse_etime(""), None);
        assert_eq!(parse_etime("ELAPSED"), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_running_process_reports_when_it_started() {
        let started = process_started_ms(std::process::id() as i32).expect("ps answers for self");
        // Read the clock after it: the start is "its now minus the elapsed
        // seconds", so a clock read first lands a few ms before a 0 s answer.
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        // This test process started moments ago.
        assert!(
            started <= now && now - started < 600_000,
            "{started} vs {now}"
        );
        assert_eq!(process_started_ms(i32::MAX), None);
    }

    /// The whole path on a real process: a command in its own group whose
    /// owner is gone is killed with its children, and its ledger file removed;
    /// the same command under a live owner is untouched.
    #[cfg(unix)]
    #[test]
    fn the_sweep_stops_a_real_leftover_command_and_only_that() {
        use std::os::unix::process::ExitStatusExt;
        let dir = std::env::temp_dir().join(format!("gg-bg-ledger-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let now_ms = || {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis() as i64
        };
        let spawn_command = || {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", "sleep 60 & wait"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .process_group(0);
            cmd.spawn().expect("spawn sh")
        };
        // An owner that is certainly dead: a child that has exited and been reaped.
        let mut gone = Command::new("true").spawn().expect("spawn true");
        let dead_owner = gone.id() as i32;
        gone.wait().unwrap();
        let self_pid = std::process::id() as i32;

        let mut orphan = spawn_command();
        let mut kept = spawn_command();
        let write = |name: &str, owner: i32, pid: u32| {
            let body = format!(
                r#"{{"owner":{owner},"processes":[{{"pid":{pid},"startedAt":{}}}]}}"#,
                now_ms()
            );
            std::fs::write(dir.join(name), body).unwrap();
        };
        write("dead.json", dead_owner, orphan.id());
        write("live.json", self_pid, kept.id());
        // Let each shell start its `sleep` so the group has a second member.
        std::thread::sleep(std::time::Duration::from_millis(300));

        let snapshot = process_snapshot().expect("ps");
        let group_of = |leader: u32| -> Vec<i32> {
            snapshot
                .iter()
                .filter(|p| p.pgid == leader as i32)
                .map(|p| p.pid)
                .collect()
        };
        let orphan_group = group_of(orphan.id());
        assert_eq!(orphan_group.len(), 2, "the shell and its sleep");
        sweep_orphan_background(&dir, &snapshot, self_pid, &HashSet::new());

        let status = orphan.wait().unwrap();
        assert_eq!(
            status.signal(),
            Some(libc::SIGKILL),
            "the leftover was killed"
        );
        let after = process_snapshot().expect("ps");
        for pid in &orphan_group {
            let alive = after
                .iter()
                .any(|p| p.pid == *pid && !p.command.contains("<defunct>"));
            assert!(!alive, "group member {pid} survived the sweep");
        }
        assert!(
            !dir.join("dead.json").exists(),
            "a dead owner's file is dropped"
        );

        assert!(
            matches!(kept.try_wait(), Ok(None)),
            "a live owner's command keeps running"
        );
        assert!(dir.join("live.json").exists());
        unsafe {
            libc::kill(-(kept.id() as i32), libc::SIGKILL);
        }
        let _ = kept.wait();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_damaged_ledger_file_reads_as_nothing() {
        assert!(serde_json::from_str::<BgLedger>("{").is_err());
        let ledger: BgLedger = serde_json::from_str(r#"{"owner":5}"#).unwrap();
        assert_eq!(ledger.owner, 5);
        assert!(ledger.processes.is_empty());
        let ledger: BgLedger = serde_json::from_str(
            r#"{"owner":5,"processes":[{"pid":7,"startedAt":1800000000000}]}"#,
        )
        .unwrap();
        assert_eq!(ledger.processes[0].pid, 7);
        assert_eq!(ledger.processes[0].started_at, T0);
    }
}
