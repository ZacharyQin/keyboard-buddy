use keyboard_buddy_core::ibus_dbus::{connect_ibus_channel, resolve_ibus_address};
use keyboard_buddy_core::paths::{
    KBPaths, MAX_CRASHES, VERSION, check_modes, fallback_to_native_execv, read_recent_crashes,
    record_crash,
};
use keyboard_buddy_core::server::CoreDaemon;
use std::path::PathBuf;
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("keyboard-buddy-core {VERSION}");
        return;
    }

    let mut ibus_mode = false;
    let mut daemon_mode = false;
    let mut data_dir_override: Option<PathBuf> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--ibus" | "-i" => ibus_mode = true,
            "--daemon" => daemon_mode = true,
            "--data-dir" => {
                if let Some(val) = args.get(i + 1) {
                    data_dir_override = Some(PathBuf::from(val));
                    i += 1;
                }
            }
            _ => {}
        }
        i += 1;
    }

    let paths = KBPaths::resolve(data_dir_override.as_deref());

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
