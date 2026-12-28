use std::ffi::CString;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

pub const NEPTUNE_TRIGGER_MAX: i32 = 32767;
pub const NEPTUNE_REPORT_LEN: usize = 64;
pub const DEFAULT_SOFT_PULL_PCT: i32 = 35;
pub const SOFT_PULL_DISABLED_AT_PCT: i32 = 92;
pub const SCHMITT_HYSTERESIS_PCT: i32 = 12;

pub fn clamp_soft_pull_pct(val: i32) -> i32 {
    val.clamp(15, 95)
}

pub fn parse_neptune_triggers(packet: &[u8]) -> Option<(i32, i32)> {
    if packet.len() < 48 {
        return None;
    }
    if packet[0] != 0x01 || packet[2] != 0x09 || packet[3] != 0x40 {
        return None;
    }
    let left_raw = u16::from_le_bytes([packet[44], packet[45]]) as i32;
    let right_raw = u16::from_le_bytes([packet[46], packet[47]]) as i32;
    let left = if left_raw > 49151 { 0 } else { left_raw.min(NEPTUNE_TRIGGER_MAX) };
    let right = if right_raw > 49151 { 0 } else { right_raw.min(NEPTUNE_TRIGGER_MAX) };
    Some((left, right))
}

#[derive(Clone, Debug)]
pub struct TriggerSchmittState {
    pub left_down: bool,
    pub right_down: bool,
    threshold_pct: i32,
    pub enabled: bool,
    on_units: i32,
    off_units: i32,
}

impl TriggerSchmittState {
    pub fn new(threshold_pct: i32) -> Self {
        let mut s = Self {
            left_down: false,
            right_down: false,
            threshold_pct: DEFAULT_SOFT_PULL_PCT,
            enabled: true,
            on_units: 11468,
            off_units: 7536,
        };
        let _ = s.set_threshold_pct(threshold_pct);
        s
    }

    pub fn threshold_pct(&self) -> i32 {
        self.threshold_pct
    }

    pub fn set_threshold_pct(&mut self, pct: i32) -> Vec<(&'static str, bool)> {
        let clamped = clamp_soft_pull_pct(pct);
        self.threshold_pct = clamped;
        self.enabled = clamped < SOFT_PULL_DISABLED_AT_PCT;
        self.on_units = ((NEPTUNE_TRIGGER_MAX as f64) * (clamped as f64 / 100.0)).round() as i32;
        let off_pct = (clamped - SCHMITT_HYSTERESIS_PCT).max(8);
        self.off_units = ((NEPTUNE_TRIGGER_MAX as f64) * (off_pct as f64 / 100.0)).round() as i32;
        if !self.enabled {
            return self.reset();
        }
        Vec::new()
    }

    pub fn reset(&mut self) -> Vec<(&'static str, bool)> {
        let mut out = Vec::new();
        if self.left_down {
            self.left_down = false;
            out.push(("left", false));
        }
        if self.right_down {
            self.right_down = false;
            out.push(("right", false));
        }
        out
    }

    pub fn update(&mut self, left_units: i32, right_units: i32) -> Vec<(&'static str, bool)> {
        if !self.enabled {
            return self.reset();
        }
        let mut out = Vec::new();
        if !self.left_down && left_units >= self.on_units {
            self.left_down = true;
            out.push(("left", true));
        } else if self.left_down && left_units <= self.off_units {
            self.left_down = false;
            out.push(("left", false));
        }

        if !self.right_down && right_units >= self.on_units {
            self.right_down = true;
            out.push(("right", true));
        } else if self.right_down && right_units <= self.off_units {
            self.right_down = false;
            out.push(("right", false));
        }
        out
    }
}

/// Parses `/sys/class/hidraw/hidrawN/device/uevent` strictly inspecting ONLY `HID_ID=` and
/// `HID_PHYS=` / `DEVPATH=` lines while explicitly skipping `HID_UNIQ=` (serial numbers).
fn parse_neptune_uevent_score(uev: &str) -> Option<i32> {
    let mut is_neptune = false;
    let mut score = 0i32;
    for line in uev.lines() {
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        let k = key.trim();
        if k.eq_ignore_ascii_case("HID_UNIQ") {
            // Privacy invariant: NEVER read or inspect device serial numbers.
            continue;
        }
        if k.eq_ignore_ascii_case("HID_ID") {
            let up = val.to_ascii_uppercase();
            if up.contains("000028DE") && up.contains("00001205") {
                is_neptune = true;
            }
        } else if k.eq_ignore_ascii_case("HID_PHYS") || k.eq_ignore_ascii_case("DEVPATH") {
            let up = val.to_ascii_uppercase();
            if up.contains("G0103") {
                score += 4;
            }
            if up.contains("/INPUT2") {
                score += 2;
            }
        }
    }
    if is_neptune { Some(score) } else { None }
}

fn has_neptune_vendor_report_descriptor(hidraw_sys_entry: &Path) -> bool {
    let desc_path = hidraw_sys_entry.join("device/report_descriptor");
    let Ok(bytes) = fs::read(&desc_path) else {
        return false;
    };
    // Valve Neptune 0x09 controller HID interface uses Vendor Usage Page 0xFFFF (0x06, 0xFF, 0xFF)
    bytes.windows(3).any(|w| w == [0x06, 0xFF, 0xFF])
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NeptuneHidrawProbe {
    pub status: &'static str, // "ready" | "permission_denied" | "not_present"
    pub matched_nodes: usize,
    pub readable_nodes: usize,
}

pub fn probe_neptune_hidraw_at(sys_hidraw: &Path, dev_dir: &Path) -> NeptuneHidrawProbe {
    let Ok(entries) = fs::read_dir(sys_hidraw) else {
        return NeptuneHidrawProbe {
            status: "not_present",
            matched_nodes: 0,
            readable_nodes: 0,
        };
    };

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum NodeOpenState {
        Ready,
        PermissionDenied,
        Missing,
    }

    let mut nodes: Vec<(i32, NodeOpenState)> = Vec::new();
    for ent in entries.flatten() {
        let name = ent.file_name();
        let Some(name_str) = name.to_str() else { continue };
        if !name_str.starts_with("hidraw") {
            continue;
        }
        let sys_entry = ent.path();
        let uevent_path = sys_entry.join("device/uevent");
        let Ok(uev) = fs::read_to_string(&uevent_path) else { continue };
        let Some(mut score) = parse_neptune_uevent_score(&uev) else { continue };
        if has_neptune_vendor_report_descriptor(&sys_entry) {
            score += 8;
        }
        let dev_path = dev_dir.join(name_str);
        let open_state = if let Ok(c_dev) = CString::new(dev_path.to_string_lossy().as_bytes()) {
            let fd = unsafe {
                libc::open(
                    c_dev.as_ptr(),
                    libc::O_RDONLY | libc::O_NONBLOCK | libc::O_CLOEXEC,
                )
            };
            if fd >= 0 {
                unsafe {
                    libc::close(fd);
                }
                NodeOpenState::Ready
            } else {
                match std::io::Error::last_os_error().raw_os_error().unwrap_or(0) {
                    libc::EACCES | libc::EPERM => NodeOpenState::PermissionDenied,
                    _ => NodeOpenState::Missing,
                }
            }
        } else {
            NodeOpenState::Missing
        };
        nodes.push((score, open_state));
    }

    if nodes.is_empty() {
        return NeptuneHidrawProbe {
            status: "not_present",
            matched_nodes: 0,
            readable_nodes: 0,
        };
    }

    // M-07: If any interface explicitly matches the target `0x09` controller endpoint
    // (`score > 0` via `G0103`, `/input2`, or `0xFFFF` vendor report descriptor), classify
    // ONLY against those target controller interfaces so a readable boot-keyboard `input0`
    // never masks `EACCES` on the real `0x09` trigger interface!
    let has_target_iface = nodes.iter().any(|(sc, _)| *sc > 0);
    let target_slice: Vec<(i32, NodeOpenState)> = if has_target_iface {
        let max_score = nodes.iter().map(|(sc, _)| *sc).max().unwrap_or(0);
        nodes.into_iter().filter(|(sc, _)| *sc == max_score || *sc >= 2).collect()
    } else {
        nodes
    };

    let matched_nodes = target_slice.len();
    let readable_nodes = target_slice
        .iter()
        .filter(|(_, st)| *st == NodeOpenState::Ready)
        .count();
    let any_perm_denied = target_slice
        .iter()
        .any(|(_, st)| *st == NodeOpenState::PermissionDenied);

    let status = if readable_nodes > 0 {
        "ready"
    } else if any_perm_denied {
        "permission_denied"
    } else {
        "not_present"
    };

    NeptuneHidrawProbe {
        status,
        matched_nodes,
        readable_nodes,
    }
}

pub fn probe_neptune_hidraw() -> NeptuneHidrawProbe {
    probe_neptune_hidraw_at(Path::new("/sys/class/hidraw"), Path::new("/dev"))
}

pub fn discover_neptune_hidraw() -> Option<String> {
    let sys_hidraw = Path::new("/sys/class/hidraw");
    let entries = fs::read_dir(sys_hidraw).ok()?;
    let mut candidates: Vec<(i32, String)> = Vec::new();

    for ent in entries.flatten() {
        let name = ent.file_name();
        let Some(name_str) = name.to_str() else { continue };
        if !name_str.starts_with("hidraw") {
            continue;
        }
        let uevent_path = ent.path().join("device/uevent");
        let Ok(uev) = fs::read_to_string(&uevent_path) else { continue };
        let Some(score) = parse_neptune_uevent_score(&uev) else { continue };
        let dev_path = format!("/dev/{name_str}");
        let Ok(c_dev) = CString::new(dev_path.as_str()) else { continue };
        let can_read = unsafe { libc::access(c_dev.as_ptr(), libc::R_OK) == 0 };
        if !can_read {
            continue;
        }
        candidates.push((score, dev_path));
    }

    if candidates.is_empty() {
        return None;
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    for (score, dev_path) in &candidates {
        if *score >= 4 {
            return Some(dev_path.clone());
        }
        let Ok(c_dev) = CString::new(dev_path.as_str()) else { continue };
        // Strictly read-only O_RDONLY | O_NONBLOCK (never sends feature reports or writes!)
        let fd = unsafe { libc::open(c_dev.as_ptr(), libc::O_RDONLY | libc::O_NONBLOCK) };
        if fd >= 0 {
            let mut pfd = libc::pollfd {
                fd,
                events: libc::POLLIN,
                revents: 0,
            };
            let ready = unsafe { libc::poll(&mut pfd, 1, 20) };
            let mut matched = false;
            if ready > 0 && (pfd.revents & libc::POLLIN) != 0 {
                let mut buf = [0u8; 64];
                let n = unsafe { libc::read(fd, buf.as_mut_ptr() as *mut libc::c_void, 64) };
                if n >= 48 && parse_neptune_triggers(&buf[..n as usize]).is_some() {
                    matched = true;
                }
            }
            unsafe {
                libc::close(fd);
            }
            if matched {
                return Some(dev_path.clone());
            }
        }
    }
    Some(candidates[0].1.clone())
}

pub struct NeptuneTriggerMonitor {
    pub schmitt: TriggerSchmittState,
    fd: Option<i32>,
    dev_path: Option<String>,
    lease_until: Option<Instant>,
    want_watch: bool,
}

impl NeptuneTriggerMonitor {
    pub fn new(initial_pct: i32) -> Self {
        Self {
            schmitt: TriggerSchmittState::new(initial_pct),
            fd: None,
            dev_path: None,
            lease_until: None,
            want_watch: false,
        }
    }

    pub fn raw_fd(&self) -> Option<i32> {
        self.fd
    }

    pub fn device_path(&self) -> Option<&str> {
        self.dev_path.as_deref()
    }

    pub fn is_open(&self) -> bool {
        self.fd.is_some()
    }

    fn detach_fd(&mut self) {
        if let Some(fd) = self.fd.take() {
            unsafe {
                libc::close(fd);
            }
        }
    }

    pub fn check_lease(&mut self) -> Vec<(&'static str, bool)> {
        let now = Instant::now();
        let active_lease = self.lease_until.map(|u| now < u).unwrap_or(false);
        let should_open = self.want_watch && self.schmitt.enabled && active_lease;
        if !should_open {
            self.want_watch = false;
            self.lease_until = None;
            if self.fd.is_some() {
                self.detach_fd();
            }
            return self.schmitt.reset();
        }
        if self.fd.is_none()
            && let Some(dev) = discover_neptune_hidraw()
            && let Ok(c_dev) = CString::new(dev.as_str())
        {
            // Strictly read-only O_RDONLY | O_NONBLOCK
            let fd = unsafe { libc::open(c_dev.as_ptr(), libc::O_RDONLY | libc::O_NONBLOCK) };
            if fd >= 0 {
                self.fd = Some(fd);
                self.dev_path = Some(dev);
            }
        }
        Vec::new()
    }

    pub fn set_watch(
        &mut self,
        active: bool,
        threshold_pct: Option<i32>,
        lease_sec: f64,
    ) -> (Vec<(&'static str, bool)>, bool, i32, Option<String>) {
        let mut transitions = Vec::new();
        if let Some(pct) = threshold_pct {
            transitions.extend(self.schmitt.set_threshold_pct(pct));
        }
        self.want_watch = active;
        if active {
            let secs = lease_sec.max(2.0);
            self.lease_until = Some(Instant::now() + Duration::from_secs_f64(secs));
        } else {
            self.lease_until = None;
        }
        transitions.extend(self.check_lease());
        (
            transitions,
            self.is_open(),
            self.schmitt.threshold_pct(),
            self.dev_path.clone(),
        )
    }

    pub fn on_readable(&mut self) -> Vec<(&'static str, bool)> {
        let Some(fd) = self.fd else {
            return Vec::new();
        };
        let mut transitions = Vec::new();
        let mut buf = [0u8; 4096];
        loop {
            let n = unsafe { libc::read(fd, buf.as_mut_ptr() as *mut libc::c_void, buf.len()) };
            if n < 0 {
                let err = std::io::Error::last_os_error();
                if err.kind() == std::io::ErrorKind::WouldBlock {
                    break;
                }
                self.dev_path = None;
                self.detach_fd();
                transitions.extend(self.schmitt.reset());
                break;
            }
            if n == 0 {
                break;
            }
            let len = n as usize;
            let mut off = 0;
            while off + NEPTUNE_REPORT_LEN <= len {
                if let Some((l, r)) = parse_neptune_triggers(&buf[off..off + NEPTUNE_REPORT_LEN]) {
                    transitions.extend(self.schmitt.update(l, r));
                }
                off += NEPTUNE_REPORT_LEN;
            }
            if off == 0 && len >= 48
                && let Some((l, r)) = parse_neptune_triggers(&buf[..len])
            {
                transitions.extend(self.schmitt.update(l, r));
            }
        }
        transitions
    }
}

impl Drop for NeptuneTriggerMonitor {
    fn drop(&mut self) {
        self.detach_fd();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn neptune_hidraw_probe_classifies_ready_permission_denied_and_not_present_without_serials() {
        let tmp = std::env::temp_dir().join(format!("kb-hidraw-probe-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        let sys_dir = tmp.join("sys");
        let dev_dir = tmp.join("dev");
        fs::create_dir_all(&sys_dir).unwrap();
        fs::create_dir_all(&dev_dir).unwrap();

        // 1) Empty -> not_present
        assert_eq!(probe_neptune_hidraw_at(&sys_dir, &dev_dir).status, "not_present");

        // 2) Matching VID:PID 28DE:1205 in sysfs while /dev/hidraw* node is absent (ENOENT) -> not_present!
        let h0 = sys_dir.join("hidraw0/device");
        fs::create_dir_all(&h0).unwrap();
        fs::write(
            h0.join("uevent"),
            "DRIVER=hid-steam\nHID_ID=0003:000028DE:00001205\nHID_PHYS=usb-0000/input0\nHID_UNIQ=DECK-SERIAL-9999\n",
        )
        .unwrap();
        let h2 = sys_dir.join("hidraw2/device");
        fs::create_dir_all(&h2).unwrap();
        fs::write(
            h2.join("uevent"),
            "DRIVER=hid-steam\nHID_ID=0003:000028DE:00001205\nHID_PHYS=usb-0000:04:00.3-3/input2\nHID_UNIQ=DECK-SERIAL-9999\n",
        )
        .unwrap();
        fs::write(h2.join("report_descriptor"), [0x06u8, 0xFF, 0xFF, 0x09, 0x01]).unwrap();
        assert_eq!(
            probe_neptune_hidraw_at(&sys_dir, &dev_dir).status,
            "not_present",
            "Missing /dev/hidraw node (ENOENT) must classify as not_present, not permission_denied"
        );

        if unsafe { libc::geteuid() } != 0 {
            // 3) Boot interface hidraw0 (input0) is readable (0o600), while target 0x09 interface
            // hidraw2 (input2 + 0xFFFF vendor page) is 0o000 (EACCES) -> MUST report permission_denied!
            let dev0 = dev_dir.join("hidraw0");
            let dev2 = dev_dir.join("hidraw2");
            fs::write(&dev0, b"").unwrap();
            fs::set_permissions(&dev0, fs::Permissions::from_mode(0o600)).unwrap();
            fs::write(&dev2, b"").unwrap();
            fs::set_permissions(&dev2, fs::Permissions::from_mode(0o000)).unwrap();
            assert_eq!(
                probe_neptune_hidraw_at(&sys_dir, &dev_dir).status,
                "permission_denied",
                "Readable input0 must NOT mask EACCES on target input2 0x09 interface"
            );

            // 4) Once target 0x09 interface hidraw2 is readable -> ready!
            fs::set_permissions(&dev2, fs::Permissions::from_mode(0o600)).unwrap();
            let p_ready = probe_neptune_hidraw_at(&sys_dir, &dev_dir);
            assert_eq!(p_ready.status, "ready");
            assert_eq!(p_ready.matched_nodes, 1);
            assert_eq!(p_ready.readable_nodes, 1);
        }

        let _ = fs::remove_dir_all(&tmp);
    }
}
