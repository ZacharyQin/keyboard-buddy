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
        let upper = uev.to_ascii_uppercase();
        if !upper.contains("000028DE") || !upper.contains("00001205") {
            continue;
        }
        let dev_path = format!("/dev/{name_str}");
        let Ok(c_dev) = CString::new(dev_path.as_str()) else { continue };
        let can_read = unsafe { libc::access(c_dev.as_ptr(), libc::R_OK) == 0 };
        if !can_read {
            continue;
        }
        let mut score = 0;
        if upper.contains("G0103") {
            score += 4;
        }
        if upper.contains("/INPUT2") {
            score += 2;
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
