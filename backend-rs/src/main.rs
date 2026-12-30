use keyboard_buddy_core::diagnostics::{CurlDiagnosticTransport, export_diagnostic_report_with, upload_diagnostic_report_with};
use keyboard_buddy_core::ibus_dbus::{connect_ibus_channel, resolve_ibus_address};
use keyboard_buddy_core::paths::{
    KBPaths, MAX_CRASHES, VERSION, check_modes, fallback_to_native_execv,
    prewarm_binary_identity, read_recent_crashes, record_crash,
};
use keyboard_buddy_core::server::CoreDaemon;
use keyboard_buddy_core::storage::{clear_storage_category, compute_storage_usage};
use keyboard_buddy_core::updater::{
    CurlFetcher, RELEASE_PUBLIC_KEY, check_for_updates_with_for_plugin,
    get_updater_status_for_plugin, install_update_direct_with, stage_verified_update_zip_with,
};
use keyboard_buddy_core::voice::{reset_legacy_dev_recording_in_state, run_voice_worker_from_env_or_fd};
use serde_json::{Value, json};
use std::io::Read;
use std::path::PathBuf;
use std::time::Instant;

fn run_maintenance_oneshot(paths: &KBPaths, plugin_dir_opt: Option<PathBuf>) {
    let plugin_dir = plugin_dir_opt.unwrap_or_else(|| {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().and_then(|b| b.parent()).map(PathBuf::from))
            .unwrap_or_else(|| paths.home.join("homebrew/plugins/keyboard-buddy"))
    });
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    let req: Value = serde_json::from_str(input.trim()).unwrap_or_else(|_| json!({}));
    let action = req.get("action").and_then(Value::as_str).unwrap_or("");

    let resp = match action {
        "updater_status" => get_updater_status_for_plugin(paths, Some(&plugin_dir)),
        "updater_check" => {
            let force = req.get("force").and_then(Value::as_bool).unwrap_or(true);
            check_for_updates_with_for_plugin(
                paths,
                Some(&plugin_dir),
                force,
                &CurlFetcher,
                &RELEASE_PUBLIC_KEY,
            )
        }
        "updater_stage_zip" => match stage_verified_update_zip_with(paths, &CurlFetcher, &RELEASE_PUBLIC_KEY) {
            Ok(v) => v,
            Err(e) => json!({"ok": false, "error": e}),
        },
        "updater_install_direct" => {
            match install_update_direct_with(paths, &plugin_dir, &CurlFetcher, &RELEASE_PUBLIC_KEY) {
                Ok(v) => v,
                Err(e) => json!({"ok": false, "error": e}),
            }
        }
        "diag_export" => {
            let fe = req
                .get("frontendErrors")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let fe_probe = req.get("frontendProbe");
            match export_diagnostic_report_with(paths, &plugin_dir, fe, fe_probe, None) {
                Ok(v) => v,
                Err(e) => json!({"ok": false, "error": e}),
            }
        }
        "diag_upload" => {
            let cat = req.get("category").and_then(Value::as_str).unwrap_or("general");
            let fe = req
                .get("frontendErrors")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let fe_probe = req.get("frontendProbe");
            let transport = CurlDiagnosticTransport::new(paths.cache_dir());
            match upload_diagnostic_report_with(paths, &plugin_dir, cat, fe, fe_probe, None, &transport) {
                Ok(v) => v,
                Err(e) => json!({"ok": false, "error": e}),
            }
        }
        "storage_usage" => compute_storage_usage(paths),
        "storage_clear" => {
            let cat = req.get("category").and_then(Value::as_str).unwrap_or("allSafe");
            match clear_storage_category(paths, cat) {
                Ok(v) => v,
                Err(e) => json!({"ok": false, "error": e}),
            }
        }
        other => json!({"ok": false, "error": format!("Unknown maintenance action: {other}")}),
    };
    println!("{}", serde_json::to_string(&resp).unwrap_or_else(|_| r#"{"ok":false}"#.into()));
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("keyboard-buddy-core {VERSION}");
        return;
    }

    let mut ibus_mode = false;
    let mut daemon_mode = false;
    let mut maintenance_mode = false;
    let mut voice_worker_mode = false;
    let mut worker_fd_arg: Option<i32> = None;
    let mut data_dir_override: Option<PathBuf> = None;
    let mut plugin_dir_override: Option<PathBuf> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--ibus" | "-i" => ibus_mode = true,
            "--daemon" => daemon_mode = true,
            "--maintenance" => maintenance_mode = true,
            "--voice-worker" => voice_worker_mode = true,
            "--worker-fd" => {
                if let Some(val) = args.get(i + 1) {
                    worker_fd_arg = val.parse::<i32>().ok();
                    i += 1;
                }
            }
            "--data-dir" => {
                if let Some(val) = args.get(i + 1) {
                    data_dir_override = Some(PathBuf::from(val));
                    i += 1;
                }
            }
            "--plugin-dir" => {
                if let Some(val) = args.get(i + 1) {
                    plugin_dir_override = Some(PathBuf::from(val));
                    i += 1;
                }
            }
            _ => {}
        }
        i += 1;
    }

    if voice_worker_mode {
        let code = run_voice_worker_from_env_or_fd(worker_fd_arg);
        std::process::exit(code);
    }

    prewarm_binary_identity();
    let paths = KBPaths::resolve(data_dir_override.as_deref());

    if maintenance_mode {
        run_maintenance_oneshot(&paths, plugin_dir_override);
        return;
    }

    // Production privacy guard: reset any legacy persisted `devRecordingEnabled: true` unless `KB_ALLOW_DEV_RECORDING=1`
    reset_legacy_dev_recording_in_state(&paths);

    if ibus_mode {
        // Line-1 Fail-Safe Host Non-Bricking Guard:
        let (rime_ready, en_ready) = check_modes(&paths);
        let prefer_simple = en_ready && !rime_ready;
        if !(rime_ready || en_ready) {
            fallback_to_native_execv(prefer_simple, &args);
        }
        let recent = read_recent_crashes(paths.uid);
        if recent.len() >= MAX_CRASHES {
            fallback_to_native_execv(prefer_simple, &args);
        }

        let started = Instant::now();
        let ibus_chan = match resolve_ibus_address(&paths)
            .ok_or_else(|| "Unable to locate running ibus-daemon address".to_string())
            .and_then(|addr| connect_ibus_channel(&addr, true))
        {
            Ok(ch) => ch,
            Err(err) => {
                eprintln!("[keyboard-buddy-core] attach_ibus failed: {err}");
                if started.elapsed().as_secs_f64() < 5.0 {
                    record_crash(paths.uid, recent);
                    fallback_to_native_execv(prefer_simple, &args);
                }
                std::process::exit(1);
            }
        };

        // Take over ibus.sock BEFORE initializing RimeLibrary so any old headless daemon
        // cleanly exits and releases rime_ice.userdb/LOCK first!
        let sock_path = paths.ibus_socket_file();
        let listener = match CoreDaemon::bind_ipc_socket(&sock_path, true) {
            Ok(l) => l,
            Err(err) => {
                eprintln!("[keyboard-buddy-core] bind_ipc_socket failed: {err}");
                std::process::exit(1);
            }
        };
        let mut daemon = CoreDaemon::new_with_channel(paths, true, Some(ibus_chan));
        daemon.run_event_loop(listener);
        return;
    }

    let _ = daemon_mode;
    let sock_path = paths.ibus_socket_file();
    let listener = match CoreDaemon::bind_ipc_socket(&sock_path, false) {
        Ok(l) => l,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => return,
        Err(e) => {
            eprintln!("[keyboard-buddy-core] failed to bind {}: {e}", sock_path.display());
            std::process::exit(1);
        }
    };
    let mut daemon = CoreDaemon::new(paths, false);
    daemon.run_event_loop(listener);
}
