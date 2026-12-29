use crate::paths::{KBPaths, load_state};
use crate::rime_ffi::{
    CandidateItem, PinyinRerankResult, RimeLibrary, RimeSessionId, STEAM_OSK_PAGE_SIZE,
    STEAM_OSK_STYLED_PAGE_SIZE, compute_steam_lookup_window, is_ascii_word,
    is_ibus_content_sensitive, resolve_accepted_skeleton,
};
use crate::trace_recorder::AsyncTraceRecorder;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::os::unix::fs::MetadataExt;

pub const KEY_BACKSPACE: u32 = 0xff08;
pub const KEY_RETURN: u32 = 0xff0d;
pub const KEY_ESCAPE: u32 = 0xff1b;
pub const KEY_KP_ENTER: u32 = 0xff8d;
pub const KEY_PAGE_UP: u32 = 0xff55;
pub const KEY_PAGE_DOWN: u32 = 0xff56;
pub const KEY_KP_PAGE_UP: u32 = 0xff9a;
pub const KEY_KP_PAGE_DOWN: u32 = 0xff9b;
pub const KEY_SHIFT_L: u32 = 0xffe1;
pub const KEY_SHIFT_R: u32 = 0xffe2;
pub const KEY_CAPS_LOCK: u32 = 0xffe5;
pub const KEY_SPACE: u32 = 0x0020;
pub const KEY_0: u32 = 0x0030;
pub const KEY_1: u32 = 0x0031;
pub const KEY_5: u32 = 0x0035;
pub const KEY_6: u32 = 0x0036;
pub const KEY_9: u32 = 0x0039;
pub const KEY_KB_LUT_SELECT_BASE: u32 = 0x0100_F800;
pub const KEY_KB_LUT_SELECT_MAX: u32 = 0x0100_F8FF;
pub const KEY_KB_IME_EXPAND_OFF: u32 = 0x0100_F900;
pub const KEY_KB_IME_EXPAND_ON: u32 = 0x0100_F901;

#[inline]
pub fn synthetic_lookup_page_no(window_offset: usize, ps: usize) -> usize {
    let ps = ps.max(1);
    if window_offset == 0 {
        0
    } else {
        (window_offset - 1) / ps + 1
    }
}

pub const MOD_SHIFT_MASK: u32 = 1 << 0;
pub const MOD_CONTROL_MASK: u32 = 1 << 2;
pub const MOD_MOD1_MASK: u32 = 1 << 3;
pub const MOD_SUPER_MASK: u32 = 1 << 26;
pub const MOD_RELEASE_MASK: u32 = 1 << 30;

pub const IBUS_PURPOSE_PASSWORD: u32 = 8;
pub const IBUS_PURPOSE_PIN: u32 = 9;

#[inline]
pub fn is_password_or_pin_purpose(purpose: u32) -> bool {
    purpose == IBUS_PURPOSE_PASSWORD || purpose == IBUS_PURPOSE_PIN
}

pub fn resolve_osk_lookup_page_size(cfg: &serde_json::Map<String, Value>) -> usize {
    let app = cfg.get("appearance").and_then(Value::as_object);
    let enabled = app
        .and_then(|a| a.get("enabled"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let floating = app
        .and_then(|a| a.get("floating"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let theme_id = app
        .and_then(|a| a.get("themeId"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("native-compat");
    let wallpaper_id = app
        .and_then(|a| a.get("wallpaperId"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let key_radius_px = app
        .and_then(|a| a.get("keyRadiusPx"))
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let key_gap_px = app
        .and_then(|a| a.get("keyGapPx"))
        .and_then(Value::as_f64)
        .unwrap_or(3.0);
    let backdrop_blur_px = app
        .and_then(|a| a.get("backdropBlurPx"))
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let bg_opacity = app
        .and_then(|a| a.get("bgOpacity"))
        .and_then(Value::as_f64)
        .unwrap_or(1.0);
    let key_opacity = app
        .and_then(|a| a.get("keyOpacity"))
        .and_then(Value::as_f64)
        .unwrap_or(1.0);

    let is_pure_stock = !enabled
        || (!floating
            && theme_id == "native-compat"
            && wallpaper_id.is_empty()
            && key_radius_px == 0.0
            && (key_gap_px - 3.0).abs() <= 0.5
            && backdrop_blur_px == 0.0
            && bg_opacity >= 0.98
            && key_opacity >= 0.98);

    if is_pure_stock {
        STEAM_OSK_PAGE_SIZE
    } else {
        STEAM_OSK_STYLED_PAGE_SIZE
    }
}

fn state_file_fingerprint(paths: &KBPaths) -> Option<i64> {
    let meta = fs::metadata(paths.state_file()).ok()?;
    Some(meta.mtime_nsec() ^ ((meta.mtime() as i64) << 20) ^ ((meta.len() as i64) << 40))
}

fn resolve_digit_lut_slot(
    keyval: u32,
    keycode: u32,
    state: u32,
    page_size: usize,
    require_osk_keycode_for_1_5: bool,
) -> Option<usize> {
    let mod_mask = state & (MOD_CONTROL_MASK | MOD_MOD1_MASK | MOD_SUPER_MASK);
    let is_osk_mod1 = mod_mask == MOD_MOD1_MASK && matches!(keycode, 2..=11);
    if mod_mask != 0 && !is_osk_mod1 {
        return None;
    }
    if (KEY_1..=KEY_5).contains(&keyval) {
        if require_osk_keycode_for_1_5 && !matches!(keycode, 0 | 2..=6) {
            return None;
        }
        if is_osk_mod1 && keycode != (keyval - KEY_1 + 2) {
            return None;
        }
        let slot = (keyval - KEY_1) as usize;
        return (slot < page_size).then_some(slot);
    }
    if page_size > STEAM_OSK_PAGE_SIZE {
        if (KEY_6..=KEY_9).contains(&keyval) && keycode == (keyval - KEY_6 + 7) {
            let slot = (keyval - KEY_1) as usize;
            return (slot < page_size).then_some(slot);
        }
        if keyval == KEY_0 && keycode == 11 {
            return (9 < page_size).then_some(9);
        }
    }
    None
}

#[derive(Clone, Debug)]
enum ResolvedRimeCandidate {
    OverrideOnly {
        text: String,
    },
    RimeGlobal {
        item: CandidateItem,
        global_index: usize,
    },
}

impl ResolvedRimeCandidate {
    fn to_candidate_item(&self) -> CandidateItem {
        match self {
            Self::OverrideOnly { text } => CandidateItem {
                text: text.clone(),
                comment: String::new(),
            },
            Self::RimeGlobal { item, .. } => item.clone(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FocusedEngineKind {
    None,
    Pinyin,
    English,
}

impl FocusedEngineKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Pinyin => "pinyin",
            Self::English => "en",
        }
    }
}

/// Six-tuple focus commit gate snapshot `(request_id, session_id, engine_kind, engine_id, focus_epoch, purpose)`
/// recorded atomically on the main event loop at PTT start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VoiceFocusSnapshot {
    pub request_id: u64,
    pub session_id: u64,
    pub engine_kind: FocusedEngineKind,
    pub engine_id: u32,
    pub focus_epoch: u64,
    pub purpose: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UiAction {
    HidePreedit,
    HideAuxiliary,
    HideLookupTable,
    UpdateAuxiliary(String, bool),
    UpdateLookupTable {
        page_size: u32,
        cursor_pos: u32,
        entries: Vec<String>,
        visible: bool,
    },
    CommitText(String),
    RegisterProperties {
        has_simp_toggle: bool,
        simplified: bool,
    },
    UpdateSimpProperty {
        simplified: bool,
    },
}

pub fn hide_all_actions(out: &mut Vec<UiAction>) {
    out.push(UiAction::HidePreedit);
    out.push(UiAction::HideAuxiliary);
    out.push(UiAction::HideLookupTable);
}

#[derive(Clone, Debug)]
pub struct EnglishSwipeSession {
    pub page_size: usize,
    pub candidates: Vec<String>,
    pub window_offset: usize,
    pub after_committed_word: bool,
}

impl EnglishSwipeSession {
    pub fn new(page_size: usize) -> Self {
        Self {
            page_size: page_size.max(1),
            candidates: Vec::new(),
            window_offset: 0,
            after_committed_word: false,
        }
    }

    pub fn set_page_size(&mut self, next_ps: usize) {
        let clamped = next_ps.max(1);
        if self.page_size != clamped {
            self.page_size = clamped;
        }
    }

    pub fn has_menu(&self) -> bool {
        !self.candidates.is_empty()
    }

    pub fn pending_word(&self) -> String {
        if self.candidates.is_empty() {
            return String::new();
        }
        let idx = self.window_offset.min(self.candidates.len() - 1);
        self.candidates[idx].clone()
    }

    pub fn reset(&mut self) {
        self.candidates.clear();
        self.window_offset = 0;
        self.after_committed_word = false;
    }

    pub fn lookup_window(&self) -> (Vec<String>, u32) {
        if self.candidates.is_empty() {
            return (Vec::new(), 0);
        }
        let ps = self.page_size.max(1);
        let start = self.window_offset.min(self.candidates.len().saturating_sub(1));
        let end = (start + ps).min(self.candidates.len());
        let page_slice: Vec<CandidateItem> = self.candidates[start..end]
            .iter()
            .map(|w| CandidateItem {
                text: w.clone(),
                comment: String::new(),
            })
            .collect();
        let is_last = (start + ps) >= self.candidates.len();
        let syn_page = synthetic_lookup_page_no(start, ps);
        compute_steam_lookup_window(&page_slice, syn_page, is_last, 0, ps)
    }

    pub fn begin_swipe(&mut self, words: &[String]) -> (String, Vec<String>, u32) {
        let mut deduped = Vec::new();
        for raw in words {
            let w = raw.trim();
            if !w.is_empty() && !deduped.iter().any(|x: &String| x == w) {
                deduped.push(w.to_string());
            }
        }
        if deduped.is_empty() {
            return (String::new(), Vec::new(), 0);
        }
        let mut auto_commit = String::new();
        if !self.candidates.is_empty() {
            let prev = self.pending_word();
            auto_commit = if self.after_committed_word {
                format!(" {prev}")
            } else {
                prev
            };
            self.after_committed_word = true;
        }
        deduped.truncate(self.page_size.max(STEAM_OSK_STYLED_PAGE_SIZE).max(60));
        self.candidates = deduped;
        self.window_offset = 0;
        let (entries, cursor_pos) = self.lookup_window();
        (auto_commit, entries, cursor_pos)
    }

    pub fn select_slot_on_page(&mut self, slot: usize) -> Option<String> {
        if self.candidates.is_empty() || slot >= self.page_size {
            return None;
        }
        let idx = self.window_offset + slot;
        if idx >= self.candidates.len() {
            return None;
        }
        let chosen = &self.candidates[idx];
        let commit_str = if self.after_committed_word {
            format!(" {chosen}")
        } else {
            chosen.clone()
        };
        self.candidates.clear();
        self.window_offset = 0;
        self.after_committed_word = true;
        Some(commit_str)
    }

    pub fn commit_on_space(&mut self) -> Option<String> {
        if self.candidates.is_empty() {
            self.after_committed_word = false;
            return None;
        }
        let chosen = {
            let pw = self.pending_word();
            if pw.is_empty() { self.candidates[0].clone() } else { pw }
        };
        let commit_str = if self.after_committed_word {
            format!(" {chosen} ")
        } else {
            format!("{chosen} ")
        };
        self.candidates.clear();
        self.window_offset = 0;
        self.after_committed_word = false;
        Some(commit_str)
    }

    pub fn flush_before_passthrough_key(&mut self) -> String {
        if self.candidates.is_empty() {
            self.after_committed_word = false;
            return String::new();
        }
        let chosen = {
            let pw = self.pending_word();
            if pw.is_empty() { self.candidates[0].clone() } else { pw }
        };
        let commit_str = if self.after_committed_word {
            format!(" {chosen}")
        } else {
            chosen
        };
        self.candidates.clear();
        self.window_offset = 0;
        self.after_committed_word = false;
        commit_str
    }

    pub fn change_page(&mut self, backward: bool) -> bool {
        if self.candidates.is_empty() {
            return false;
        }
        let ps = self.page_size.max(1);
        if backward {
            if self.window_offset == 0 {
                return false;
            }
            self.window_offset = self.window_offset.saturating_sub(ps);
            true
        } else {
            let next_offset = self.window_offset + ps;
            if next_offset >= self.candidates.len() {
                return false;
            }
            self.window_offset = next_offset;
            true
        }
    }

    pub fn cancel_pending(&mut self) -> bool {
        if !self.candidates.is_empty() {
            self.candidates.clear();
            self.window_offset = 0;
            return true;
        }
        self.after_committed_word = false;
        false
    }
}

pub struct PinyinEngineInstance {
    pub id: u32,
    pub path: String,
    pub enabled_flag: bool,
    pub simplified: bool,
    state_mtime_ns: i64,
    page_size_mtime_ns: i64,
    reload_epoch: i64,
    pub max_styled_page_size: usize,
    pub ime_expanded: bool,
    pub window_offset: usize,
    last_rime_input: String,
    pub schema_id: String,
    pub session_id: RimeSessionId,
    pub last_input_was_swipe: bool,
    pub swipe_override_page0: Option<Vec<String>>,
    pub standalone_candidates: Vec<String>,
    pub last_swipe_committed_ascii: bool,
    pub sensitive_context: bool,
    pub content_purpose: u32,
    pending_trace_id: Option<String>,
    pending_trace_skeletons: HashMap<String, String>,
    pending_trace_pinyin: String,
    pending_accept_meta: (Option<i64>, String),
    last_committed_trace_id: Option<String>,
    pub active_swipe_token: Option<u64>,
    pub composition_seq: u64,
}

impl PinyinEngineInstance {
    pub fn new(id: u32, path: String, initial_schema: &str, initial_epoch: i64) -> Self {
        Self {
            id,
            path,
            enabled_flag: true,
            simplified: true,
            state_mtime_ns: -1,
            page_size_mtime_ns: -1,
            reload_epoch: initial_epoch,
            max_styled_page_size: STEAM_OSK_PAGE_SIZE,
            ime_expanded: false,
            window_offset: 0,
            last_rime_input: String::new(),
            schema_id: initial_schema.to_string(),
            session_id: 0,
            last_input_was_swipe: false,
            swipe_override_page0: None,
            standalone_candidates: Vec::new(),
            last_swipe_committed_ascii: false,
            sensitive_context: false,
            content_purpose: 0,
            pending_trace_id: None,
            pending_trace_skeletons: HashMap::new(),
            pending_trace_pinyin: String::new(),
            pending_accept_meta: (None, "slot".into()),
            last_committed_trace_id: None,
            active_swipe_token: None,
            composition_seq: 1,
        }
    }

    #[inline]
    pub fn effective_page_size(&self) -> usize {
        if self.ime_expanded && self.max_styled_page_size >= STEAM_OSK_STYLED_PAGE_SIZE {
            STEAM_OSK_STYLED_PAGE_SIZE
        } else {
            STEAM_OSK_PAGE_SIZE
        }
    }

    pub fn apply_resolved_page_size(&mut self, page_size: usize) {
        let clamped = page_size.max(1);
        self.max_styled_page_size = clamped;
        if self.max_styled_page_size < STEAM_OSK_STYLED_PAGE_SIZE {
            self.ime_expanded = false;
        }
    }

    pub fn sync_page_size_if_changed(&mut self, paths: &KBPaths) {
        let Some(fp) = state_file_fingerprint(paths) else {
            if self.page_size_mtime_ns != -2 {
                self.page_size_mtime_ns = -2;
                self.apply_resolved_page_size(STEAM_OSK_PAGE_SIZE);
            }
            return;
        };
        if fp == self.page_size_mtime_ns {
            return;
        }
        self.page_size_mtime_ns = fp;
        let cfg = load_state(paths);
        self.apply_resolved_page_size(resolve_osk_lookup_page_size(&cfg));
    }

    pub fn bump_composition_seq(&mut self) -> u64 {
        self.composition_seq = self.composition_seq.saturating_add(1);
        self.composition_seq
    }

    pub fn has_live_composition(&self, rime: Option<&RimeLibrary>) -> bool {
        if !self.standalone_candidates.is_empty() {
            return true;
        }
        if let Some(lib) = rime
            && self.session_id != 0
            && lib.is_composing(self.session_id)
        {
            return true;
        }
        false
    }

    pub fn clear_swipe_flags(&mut self) {
        self.active_swipe_token = None;
        self.bump_composition_seq();
        self.last_input_was_swipe = false;
        self.swipe_override_page0 = None;
        self.standalone_candidates.clear();
        self.ime_expanded = false;
        self.window_offset = 0;
        self.last_rime_input.clear();
    }

    pub fn clear_trace_tracking(&mut self) {
        self.pending_trace_id = None;
        self.pending_trace_skeletons.clear();
        self.pending_trace_pinyin.clear();
        self.pending_accept_meta = (None, "slot".into());
        self.last_committed_trace_id = None;
    }

    pub fn attach_recorded_trace(
        &mut self,
        trace_id: Option<String>,
        word_skeletons: HashMap<String, String>,
        fallback_pinyin: &str,
    ) {
        self.pending_trace_id = trace_id;
        self.pending_trace_skeletons = word_skeletons;
        self.pending_trace_pinyin = fallback_pinyin.to_string();
        self.pending_accept_meta = (None, "slot".into());
        self.last_committed_trace_id = None;
    }

    pub(crate) fn accept_pending_trace(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        chosen: &str,
        slot: Option<i64>,
        via: &str,
    ) {
        let Some(tid) = self.pending_trace_id.take() else { return };
        let clean = chosen.trim();
        let sk = resolve_accepted_skeleton(clean, &self.pending_trace_skeletons, &self.pending_trace_pinyin);
        recorder.update_trace_outcome(
            paths,
            &tid,
            if clean.is_empty() { None } else { Some(clean.to_string()) },
            if sk.is_empty() { None } else { Some(sk) },
            slot,
            Some(via.to_string()),
            None,
        );
        self.pending_trace_skeletons.clear();
        self.pending_trace_pinyin.clear();
        self.pending_accept_meta = (None, "slot".into());
        self.last_committed_trace_id = Some(tid);
    }

    pub fn rollback_owned_swipe(
        &mut self,
        token: u64,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: Option<&RimeLibrary>,
        actions: &mut Vec<UiAction>,
    ) -> bool {
        if self.active_swipe_token != Some(token) {
            return false;
        }
        self.active_swipe_token = None;
        self.reject_pending_trace(paths, recorder, "canceled_panel");
        if let Some(lib) = rime
            && self.session_id != 0
        {
            lib.clear_composition(self.session_id);
        }
        self.clear_swipe_flags();
        hide_all_actions(actions);
        true
    }

    pub fn current_composition_tokens(&self, rime: Option<&RimeLibrary>) -> Vec<String> {
        let mut out = Vec::new();
        if let Some(cur) = self.standalone_candidates.get(self.window_offset)
            && !cur.is_empty()
        {
            out.push(cur.clone());
        }
        if let Some(first) = self.standalone_candidates.first()
            && !first.is_empty()
            && !out.contains(first)
        {
            out.push(first.clone());
        }
        if let Some(ov) = self.swipe_override_page0.as_ref().and_then(|v| v.first())
            && !ov.is_empty()
        {
            out.push(ov.clone());
        }
        if let Some(lib) = rime
            && self.session_id != 0
            && lib.is_composing(self.session_id)
        {
            let snap = lib.get_context_snapshot(self.session_id);
            let pre = snap.preedit.trim().to_string();
            if !pre.is_empty() {
                out.push(pre.replace("'", " "));
                out.push(pre);
            }
            if let Some(c0) = snap.candidates.first()
                && !c0.text.trim().is_empty()
            {
                out.push(c0.text.trim().to_string());
            }
        }
        out
    }

    fn reject_pending_trace(&mut self, paths: &KBPaths, recorder: &AsyncTraceRecorder, via: &str) {
        let tid = self.pending_trace_id.take();
        self.clear_trace_tracking();
        if let Some(tid) = tid {
            recorder.update_trace_outcome(paths, &tid, None, None, None, Some(via.to_string()), Some(true));
        }
    }

    fn reject_last_committed_trace(&mut self, paths: &KBPaths, recorder: &AsyncTraceRecorder) {
        if let Some(tid) = self.last_committed_trace_id.take() {
            recorder.update_trace_outcome(paths, &tid, None, None, None, None, Some(true));
        }
    }

    pub(crate) fn commit_swipe_token(&mut self, token: &str, actions: &mut Vec<UiAction>) {
        if token.is_empty() {
            return;
        }
        let is_asc = is_ascii_word(token);
        let out = if self.last_swipe_committed_ascii && is_asc {
            format!(" {token}")
        } else {
            token.to_string()
        };
        self.last_swipe_committed_ascii = is_asc;
        actions.push(UiAction::CommitText(out));
    }

    pub fn ensure_session(
        &mut self,
        rime: &RimeLibrary,
        probe_sid: &mut RimeSessionId,
    ) -> RimeSessionId {
        let prev = self.session_id;
        self.session_id = rime.ensure_session(self.session_id, Some(&self.schema_id));
        if self.session_id != prev && self.session_id != 0 {
            rime.set_simplified(self.session_id, self.simplified);
        }
        *probe_sid = rime.ensure_session(*probe_sid, Some(&self.schema_id));
        if *probe_sid != 0 {
            rime.set_simplified(*probe_sid, self.simplified);
        }
        self.session_id
    }

    pub fn sync_state_if_changed(
        &mut self,
        paths: &KBPaths,
        rime: &mut Option<RimeLibrary>,
        probe_sid: &mut RimeSessionId,
        actions: &mut Vec<UiAction>,
    ) {
        let Some(mtime) = state_file_fingerprint(paths) else {
            self.enabled_flag = false;
            return;
        };
        if mtime == self.state_mtime_ns {
            return;
        }
        self.state_mtime_ns = mtime;
        self.page_size_mtime_ns = mtime;
        let cfg = load_state(paths);
        self.apply_resolved_page_size(resolve_osk_lookup_page_size(&cfg));
        self.enabled_flag = cfg.get("enabled").and_then(Value::as_bool).unwrap_or(false);
        let new_schema = cfg
            .get("activeSchema")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("rime_ice")
            .to_string();
        let new_epoch = cfg.get("reloadEpoch").and_then(Value::as_i64).unwrap_or(0);

        if rime.is_none()
            && self.enabled_flag
            && paths.librime_so().is_file()
            && paths.rime_user_dir().join("build/default.yaml").is_file()
            && let Ok(mut lib) = RimeLibrary::open(&paths.librime_so())
        {
            lib.initialize(&paths.shared_data_dir(), &paths.rime_user_dir(), "rime.keyboard-buddy");
            *probe_sid = lib.create_session(Some(&new_schema));
            *rime = Some(lib);
        }

        let Some(lib) = rime.as_mut() else {
            self.clear_swipe_flags();
            hide_all_actions(actions);
            return;
        };

        if !self.enabled_flag {
            if self.session_id != 0 {
                lib.clear_composition(self.session_id);
            }
            self.clear_swipe_flags();
            hide_all_actions(actions);
            return;
        }

        if new_epoch != self.reload_epoch {
            self.reload_epoch = new_epoch;
            self.schema_id = new_schema;
            self.session_id = 0;
            *probe_sid = 0;
            lib.initialize(&paths.shared_data_dir(), &paths.rime_user_dir(), "rime.keyboard-buddy");
            let _ = self.ensure_session(lib, probe_sid);
        } else if new_schema != self.schema_id {
            self.schema_id = new_schema;
            let sid = self.ensure_session(lib, probe_sid);
            if sid != 0 {
                lib.select_schema(sid, &self.schema_id);
                lib.set_simplified(sid, self.simplified);
            }
            if *probe_sid != 0 {
                lib.select_schema(*probe_sid, &self.schema_id);
                lib.set_simplified(*probe_sid, self.simplified);
            }
        }
    }

    pub fn render_standalone_ui(&self, actions: &mut Vec<UiAction>) {
        if self.standalone_candidates.is_empty() {
            hide_all_actions(actions);
            return;
        }
        let ps = self.effective_page_size();
        actions.push(UiAction::HidePreedit);
        let start = self
            .window_offset
            .min(self.standalone_candidates.len().saturating_sub(1));
        let end = (start + ps).min(self.standalone_candidates.len());
        let page_slice: Vec<CandidateItem> = self.standalone_candidates[start..end]
            .iter()
            .map(|w| CandidateItem {
                text: w.clone(),
                comment: String::new(),
            })
            .collect();
        let is_last = (start + ps) >= self.standalone_candidates.len();
        let syn_page = synthetic_lookup_page_no(start, ps);
        let (entries, cursor_pos) =
            compute_steam_lookup_window(&page_slice, syn_page, is_last, 0, ps);
        if entries.is_empty() {
            hide_all_actions(actions);
            return;
        }
        actions.push(UiAction::HideAuxiliary);
        actions.push(UiAction::UpdateLookupTable {
            page_size: ps as u32,
            cursor_pos,
            entries,
            visible: true,
        });
    }

    fn resolve_rime_window(
        &self,
        rime: &RimeLibrary,
        sid: RimeSessionId,
        window_offset: usize,
        ps: usize,
    ) -> Option<(Vec<ResolvedRimeCandidate>, bool)> {
        if !rime.supports_candidate_list() {
            return None;
        }
        let ps = ps.max(1);
        if let Some(ov) = &self.swipe_override_page0
            && !ov.is_empty()
        {
            let needed = window_offset + ps + 1;
            let raw = rime.list_candidates_from(sid, 0, needed + ov.len() + 8);
            let mut stream: Vec<ResolvedRimeCandidate> = Vec::with_capacity(needed);
            let mut seen: HashSet<String> = HashSet::with_capacity(needed + ov.len());
            for w in ov {
                if w.is_empty() || !seen.insert(w.clone()) {
                    continue;
                }
                if !is_ascii_word(w)
                    && let Some((g_idx, item)) = raw.iter().enumerate().find(|(_, it)| it.text == *w)
                {
                    stream.push(ResolvedRimeCandidate::RimeGlobal {
                        item: CandidateItem {
                            text: w.clone(),
                            comment: item.comment.clone(),
                        },
                        global_index: g_idx,
                    });
                } else {
                    stream.push(ResolvedRimeCandidate::OverrideOnly { text: w.clone() });
                }
            }
            for (g_idx, item) in raw.into_iter().enumerate() {
                if stream.len() >= needed {
                    break;
                }
                if !item.text.is_empty() && seen.insert(item.text.clone()) {
                    stream.push(ResolvedRimeCandidate::RimeGlobal {
                        item,
                        global_index: g_idx,
                    });
                }
            }
            if window_offset >= stream.len() {
                return Some((Vec::new(), true));
            }
            let is_last = stream.len() <= window_offset + ps;
            let page_items = stream.into_iter().skip(window_offset).take(ps).collect();
            return Some((page_items, is_last));
        }

        let raw = rime.list_candidates_from(sid, window_offset, ps + 1);
        let is_last = raw.len() <= ps;
        let page_items = raw
            .into_iter()
            .take(ps)
            .enumerate()
            .map(|(k, item)| ResolvedRimeCandidate::RimeGlobal {
                item,
                global_index: window_offset + k,
            })
            .collect();
        Some((page_items, is_last))
    }

    pub fn flush_commit_and_ui(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: &RimeLibrary,
        sid: RimeSessionId,
        actions: &mut Vec<UiAction>,
    ) {
        if sid == 0 {
            hide_all_actions(actions);
            return;
        }
        if let Some(committed) = rime.poll_commit(sid) {
            let (p_slot, p_via) = self.pending_accept_meta.clone();
            self.accept_pending_trace(paths, recorder, &committed, p_slot, &p_via);
            self.clear_swipe_flags();
            self.last_swipe_committed_ascii = is_ascii_word(&committed);
            actions.push(UiAction::CommitText(committed));
        }

        let snap = rime.get_context_snapshot(sid);
        if !snap.is_composing {
            self.clear_swipe_flags();
            hide_all_actions(actions);
            return;
        }

        let cur_input_sig = format!("{}{}", rime.get_input(sid), snap.preedit);
        if cur_input_sig != self.last_rime_input {
            if !self.last_rime_input.is_empty() {
                self.window_offset = 0;
                self.ime_expanded = false;
            }
            self.last_rime_input = cur_input_sig;
        }

        actions.push(UiAction::HidePreedit);
        if !snap.preedit.is_empty() {
            actions.push(UiAction::UpdateAuxiliary(snap.preedit.clone(), true));
        } else {
            actions.push(UiAction::HideAuxiliary);
        }

        let ps = self.effective_page_size();
        let (cands_for_page, page_no, is_last, highlighted) =
            if let Some((mut page_items, mut last_flag)) =
                self.resolve_rime_window(rime, sid, self.window_offset, ps)
            {
                if page_items.is_empty() && self.window_offset > 0 {
                    self.window_offset = 0;
                    if let Some((p0_items, p0_last)) = self.resolve_rime_window(rime, sid, 0, ps) {
                        page_items = p0_items;
                        last_flag = p0_last;
                    }
                }
                let cands: Vec<CandidateItem> = page_items
                    .iter()
                    .map(ResolvedRimeCandidate::to_candidate_item)
                    .collect();
                let hi = if self.window_offset == 0 && self.swipe_override_page0.is_none() {
                    snap.highlighted_index.min(cands.len().saturating_sub(1))
                } else {
                    0
                };
                let syn_page = synthetic_lookup_page_no(self.window_offset, ps);
                (cands, syn_page, last_flag, hi)
            } else {
                let cands: Vec<CandidateItem> = if snap.page_no == 0
                    && let Some(ov) = &self.swipe_override_page0
                {
                    ov.iter()
                        .map(|w| CandidateItem {
                            text: w.clone(),
                            comment: String::new(),
                        })
                        .collect()
                } else {
                    self.swipe_override_page0 = None;
                    snap.candidates
                };
                (cands, snap.page_no, snap.is_last_page, snap.highlighted_index)
            };

        let (entries, cursor_pos) =
            compute_steam_lookup_window(&cands_for_page, page_no, is_last, highlighted, ps);
        if entries.is_empty() {
            actions.push(UiAction::HideLookupTable);
            return;
        }
        actions.push(UiAction::UpdateLookupTable {
            page_size: ps as u32,
            cursor_pos,
            entries,
            visible: true,
        });
    }

    pub fn select_slot_with_override(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: &RimeLibrary,
        sid: RimeSessionId,
        slot: usize,
        via: &str,
        actions: &mut Vec<UiAction>,
    ) -> bool {
        let ps = self.effective_page_size();
        if slot >= ps {
            return false;
        }
        if !self.standalone_candidates.is_empty() {
            let idx = self.window_offset + slot;
            if idx < self.standalone_candidates.len() {
                let chosen = self.standalone_candidates[idx].clone();
                self.accept_pending_trace(paths, recorder, &chosen, Some(idx as i64), via);
                self.clear_swipe_flags();
                hide_all_actions(actions);
                self.commit_swipe_token(&chosen, actions);
                return true;
            }
            return false;
        }
        if sid == 0 {
            return false;
        }
        let cur_offset = self.window_offset;
        if let Some((page_items, _)) = self.resolve_rime_window(rime, sid, cur_offset, ps) {
            let Some(target) = page_items.get(slot) else {
                return false;
            };
            let ui_idx = (cur_offset + slot) as i64;
            match target {
                ResolvedRimeCandidate::OverrideOnly { text } => {
                    let chosen = text.clone();
                    self.clear_swipe_flags();
                    self.accept_pending_trace(paths, recorder, &chosen, Some(ui_idx), via);
                    rime.clear_composition(sid);
                    hide_all_actions(actions);
                    self.commit_swipe_token(&chosen, actions);
                    return true;
                }
                ResolvedRimeCandidate::RimeGlobal { global_index, .. } => {
                    let g_idx = *global_index;
                    self.pending_accept_meta = (Some(ui_idx), via.to_string());
                    self.clear_swipe_flags();
                    let handled = if rime.select_candidate_global(sid, g_idx) {
                        true
                    } else if cur_offset == 0 && g_idx < STEAM_OSK_PAGE_SIZE {
                        rime.select_candidate_on_page(sid, g_idx)
                    } else {
                        false
                    };
                    self.flush_commit_and_ui(paths, recorder, rime, sid, actions);
                    return handled;
                }
            }
        }

        let snap = rime.get_context_snapshot(sid);
        if snap.page_no == 0
            && let Some(ov) = &self.swipe_override_page0
            && slot < ov.len()
        {
            let chosen = ov[slot].clone();
            self.clear_swipe_flags();
            if !is_ascii_word(&chosen) {
                for (idx, item) in snap.candidates.iter().take(ps).enumerate() {
                    if item.text == chosen {
                        self.pending_accept_meta = (Some(slot as i64), via.to_string());
                        let handled = rime.select_candidate_on_page(sid, idx);
                        self.flush_commit_and_ui(paths, recorder, rime, sid, actions);
                        return handled;
                    }
                }
            }
            self.accept_pending_trace(paths, recorder, &chosen, Some(slot as i64), via);
            rime.clear_composition(sid);
            hide_all_actions(actions);
            self.commit_swipe_token(&chosen, actions);
            return true;
        }

        self.pending_accept_meta = (Some((snap.page_no * ps + slot) as i64), via.to_string());
        self.clear_swipe_flags();
        let handled = rime.select_candidate_on_page(sid, slot);
        self.flush_commit_and_ui(paths, recorder, rime, sid, actions);
        handled
    }

    pub fn flush_pending_previous_swipe(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: &RimeLibrary,
        sid: RimeSessionId,
        actions: &mut Vec<UiAction>,
    ) {
        let ps = self.effective_page_size();
        if !self.standalone_candidates.is_empty() {
            let idx = self.window_offset.min(self.standalone_candidates.len() - 1);
            let chosen = self.standalone_candidates[idx].clone();
            self.accept_pending_trace(paths, recorder, &chosen, Some(idx as i64), "next_swipe");
            self.clear_swipe_flags();
            self.commit_swipe_token(&chosen, actions);
            return;
        }
        if sid != 0 && rime.is_composing(sid) {
            if self.window_offset > 0
                && let Some((page_items, _)) = self.resolve_rime_window(rime, sid, self.window_offset, ps)
                && let Some(first) = page_items.first()
            {
                let chosen = first.to_candidate_item().text;
                let idx = self.window_offset as i64;
                self.accept_pending_trace(paths, recorder, &chosen, Some(idx), "next_swipe");
                rime.clear_composition(sid);
                self.clear_swipe_flags();
                self.commit_swipe_token(&chosen, actions);
                return;
            }
            let snap = rime.get_context_snapshot(sid);
            if self.window_offset == 0
                && snap.page_no == 0
                && let Some(ov) = &self.swipe_override_page0
                && !ov.is_empty()
            {
                let chosen = ov[0].clone();
                self.accept_pending_trace(paths, recorder, &chosen, Some(0), "next_swipe");
                rime.clear_composition(sid);
                self.clear_swipe_flags();
                self.commit_swipe_token(&chosen, actions);
            } else {
                rime.commit_composition(sid);
                let prev_commit = rime.poll_commit(sid);
                if let Some(ref c) = prev_commit {
                    self.accept_pending_trace(paths, recorder, c, Some(0), "next_swipe");
                }
                self.clear_swipe_flags();
                if let Some(c) = prev_commit {
                    self.last_swipe_committed_ascii = is_ascii_word(&c);
                    actions.push(UiAction::CommitText(c));
                }
                rime.clear_composition(sid);
            }
        }
    }

    pub fn apply_pinyin_swipe(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: &RimeLibrary,
        probe_sid: &mut RimeSessionId,
        reranked: &PinyinRerankResult,
        actions: &mut Vec<UiAction>,
    ) -> Vec<String> {
        self.apply_pinyin_swipe_inner(paths, recorder, rime, probe_sid, reranked, true, actions)
    }

    pub fn apply_pinyin_swipe_without_flushing_prior(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: &RimeLibrary,
        probe_sid: &mut RimeSessionId,
        reranked: &PinyinRerankResult,
        actions: &mut Vec<UiAction>,
    ) -> Vec<String> {
        self.apply_pinyin_swipe_inner(paths, recorder, rime, probe_sid, reranked, false, actions)
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_pinyin_swipe_inner(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: &RimeLibrary,
        probe_sid: &mut RimeSessionId,
        reranked: &PinyinRerankResult,
        flush_prior: bool,
        actions: &mut Vec<UiAction>,
    ) -> Vec<String> {
        self.sync_page_size_if_changed(paths);
        let sid = self.ensure_session(rime, probe_sid);
        if sid == 0 {
            return Vec::new();
        }
        if flush_prior {
            self.flush_pending_previous_swipe(paths, recorder, rime, sid, actions);
        }
        self.ime_expanded = false;
        self.window_offset = 0;
        let ps = self.effective_page_size();
        self.bump_composition_seq();

        if reranked.best_pinyin.is_empty() {
            self.last_input_was_swipe = true;
            self.standalone_candidates = if !reranked.candidates.is_empty() {
                reranked.candidates.clone()
            } else {
                reranked.override_page0.clone()
            };
            self.standalone_candidates
                .truncate(STEAM_OSK_STYLED_PAGE_SIZE.max(60));
            self.render_standalone_ui(actions);
            return self
                .standalone_candidates
                .iter()
                .take(ps)
                .cloned()
                .collect();
        }

        let rime_input = crate::shuangpin::encode_skeleton_for_rime_schema(&reranked.best_pinyin, &self.schema_id);
        rime.set_input(sid, &rime_input);
        self.last_input_was_swipe = true;
        self.swipe_override_page0 = Some(reranked.override_page0.clone());
        self.flush_commit_and_ui(paths, recorder, rime, sid, actions);
        if let Some(UiAction::UpdateLookupTable { entries, .. }) = actions
            .iter()
            .rev()
            .find(|a| matches!(a, UiAction::UpdateLookupTable { .. }))
        {
            let non_empty: Vec<String> = entries.iter().filter(|s| !s.is_empty()).cloned().collect();
            if !non_empty.is_empty() {
                return non_empty;
            }
        }
        if !reranked.override_page0.is_empty() {
            reranked.override_page0.clone()
        } else {
            let snap = rime.get_context_snapshot(sid);
            snap.candidates.into_iter().map(|c| c.text).collect()
        }
    }

    pub fn reset_to_simplified_default(&mut self, rime: Option<&RimeLibrary>, actions: &mut Vec<UiAction>) {
        self.simplified = true;
        if let Some(lib) = rime
            && self.session_id != 0
        {
            lib.set_simplified(self.session_id, true);
        }
        actions.push(UiAction::RegisterProperties {
            has_simp_toggle: true,
            simplified: true,
        });
    }

    pub fn on_set_content_type(&mut self, purpose: u32, hints: u32) {
        self.sensitive_context = is_ibus_content_sensitive(purpose, hints);
        self.content_purpose = purpose;
    }

    pub fn on_enable(
        &mut self,
        paths: &KBPaths,
        rime: &mut Option<RimeLibrary>,
        probe_sid: &mut RimeSessionId,
        actions: &mut Vec<UiAction>,
    ) {
        self.ime_expanded = false;
        self.window_offset = 0;
        self.sync_state_if_changed(paths, rime, probe_sid, actions);
        if self.enabled_flag
            && let Some(lib) = rime.as_ref()
        {
            let _ = self.ensure_session(lib, probe_sid);
        }
        actions.push(UiAction::RegisterProperties {
            has_simp_toggle: true,
            simplified: self.simplified,
        });
    }

    pub fn on_focus_in(
        &mut self,
        paths: &KBPaths,
        rime: &mut Option<RimeLibrary>,
        probe_sid: &mut RimeSessionId,
        actions: &mut Vec<UiAction>,
    ) {
        self.ime_expanded = false;
        self.window_offset = 0;
        self.sync_state_if_changed(paths, rime, probe_sid, actions);
        actions.push(UiAction::RegisterProperties {
            has_simp_toggle: true,
            simplified: self.simplified,
        });
    }

    pub fn on_disable(&mut self, rime: Option<&RimeLibrary>, actions: &mut Vec<UiAction>) {
        if let Some(lib) = rime
            && self.session_id != 0
        {
            lib.clear_composition(self.session_id);
        }
        self.sensitive_context = false;
        self.content_purpose = 0;
        self.clear_trace_tracking();
        self.clear_swipe_flags();
        self.last_swipe_committed_ascii = false;
        hide_all_actions(actions);
    }

    pub fn on_focus_out_or_reset(&mut self, rime: Option<&RimeLibrary>, actions: &mut Vec<UiAction>) {
        if let Some(lib) = rime
            && self.session_id != 0
        {
            lib.clear_composition(self.session_id);
        }
        self.clear_trace_tracking();
        self.clear_swipe_flags();
        self.last_swipe_committed_ascii = false;
        hide_all_actions(actions);
    }

    pub fn on_property_activate(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: Option<&RimeLibrary>,
        probe_sid: &mut RimeSessionId,
        prop_name: &str,
        actions: &mut Vec<UiAction>,
    ) {
        if prop_name == "mode.simp"
            && let Some(lib) = rime
        {
            self.simplified = !self.simplified;
            let sid = self.ensure_session(lib, probe_sid);
            lib.set_simplified(sid, self.simplified);
            actions.push(UiAction::UpdateSimpProperty {
                simplified: self.simplified,
            });
            if lib.is_composing(sid) {
                self.swipe_override_page0 = None;
                self.flush_commit_and_ui(paths, recorder, lib, sid, actions);
            }
        }
    }

    pub fn on_candidate_clicked(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: Option<&RimeLibrary>,
        probe_sid: &mut RimeSessionId,
        index: u32,
        actions: &mut Vec<UiAction>,
    ) {
        self.sync_page_size_if_changed(paths);
        let Some(lib) = rime else { return };
        if !self.enabled_flag {
            return;
        }
        self.active_swipe_token = None;
        let ps = self.effective_page_size();
        let sid = self.ensure_session(lib, probe_sid);
        if !self.standalone_candidates.is_empty() || lib.is_composing(sid) {
            let _ = self.select_slot_with_override(
                paths,
                recorder,
                lib,
                sid,
                (index as usize) % ps,
                "slot",
                actions,
            );
        }
    }

    pub fn on_page_up(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: Option<&RimeLibrary>,
        probe_sid: &mut RimeSessionId,
        actions: &mut Vec<UiAction>,
    ) {
        self.sync_page_size_if_changed(paths);
        let Some(lib) = rime else { return };
        if !self.enabled_flag {
            return;
        }
        let ps = self.effective_page_size();
        if !self.standalone_candidates.is_empty() {
            if self.window_offset > 0 {
                self.window_offset = self.window_offset.saturating_sub(ps);
                self.render_standalone_ui(actions);
            }
            return;
        }
        let sid = self.ensure_session(lib, probe_sid);
        if lib.is_composing(sid) {
            if lib.supports_candidate_list() {
                if self.window_offset > 0 {
                    self.window_offset = self.window_offset.saturating_sub(ps);
                    self.flush_commit_and_ui(paths, recorder, lib, sid, actions);
                }
            } else {
                self.swipe_override_page0 = None;
                lib.change_page(sid, true);
                self.flush_commit_and_ui(paths, recorder, lib, sid, actions);
            }
        }
    }

    pub fn on_page_down(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: Option<&RimeLibrary>,
        probe_sid: &mut RimeSessionId,
        actions: &mut Vec<UiAction>,
    ) {
        self.sync_page_size_if_changed(paths);
        let Some(lib) = rime else { return };
        if !self.enabled_flag {
            return;
        }
        let ps = self.effective_page_size();
        if !self.standalone_candidates.is_empty() {
            let next_offset = self.window_offset + ps;
            if next_offset < self.standalone_candidates.len() {
                self.window_offset = next_offset;
                self.render_standalone_ui(actions);
            }
            return;
        }
        let sid = self.ensure_session(lib, probe_sid);
        if lib.is_composing(sid) {
            if lib.supports_candidate_list() {
                let next_offset = self.window_offset + ps;
                if let Some((next_items, _)) = self.resolve_rime_window(lib, sid, next_offset, ps)
                    && !next_items.is_empty()
                {
                    self.window_offset = next_offset;
                    self.flush_commit_and_ui(paths, recorder, lib, sid, actions);
                }
            } else {
                self.swipe_override_page0 = None;
                lib.change_page(sid, false);
                self.flush_commit_and_ui(paths, recorder, lib, sid, actions);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn on_process_key_event(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        rime: &mut Option<RimeLibrary>,
        probe_sid: &mut RimeSessionId,
        keyval: u32,
        keycode: u32,
        state: u32,
        actions: &mut Vec<UiAction>,
    ) -> bool {
        if matches!(keyval, KEY_KB_IME_EXPAND_OFF | KEY_KB_IME_EXPAND_ON) {
            if (state & MOD_RELEASE_MASK) != 0 {
                return true;
            }
            self.sync_state_if_changed(paths, rime, probe_sid, actions);
            self.sync_page_size_if_changed(paths);
            if !self.enabled_flag {
                self.ime_expanded = false;
                return true;
            }
            let has_standalone = !self.standalone_candidates.is_empty();
            let sid = if let Some(lib) = rime.as_ref() {
                self.ensure_session(lib, probe_sid)
            } else {
                0
            };
            let composing = if let Some(lib) = rime.as_ref() {
                sid != 0 && lib.is_composing(sid)
            } else {
                false
            };
            if keyval == KEY_KB_IME_EXPAND_ON {
                if (has_standalone || composing)
                    && self.max_styled_page_size >= STEAM_OSK_STYLED_PAGE_SIZE
                {
                    self.ime_expanded = true;
                    if has_standalone {
                        self.render_standalone_ui(actions);
                    } else if let Some(lib) = rime.as_ref() {
                        self.flush_commit_and_ui(paths, recorder, lib, sid, actions);
                    }
                } else {
                    self.ime_expanded = false;
                }
                return true;
            }
            self.ime_expanded = false;
            if has_standalone {
                self.render_standalone_ui(actions);
            } else if composing
                && let Some(lib) = rime.as_ref()
            {
                self.flush_commit_and_ui(paths, recorder, lib, sid, actions);
            }
            return true;
        }

        if (state & MOD_RELEASE_MASK) != 0 {
            return false;
        }
        self.active_swipe_token = None;
        self.bump_composition_seq();
        self.sync_state_if_changed(paths, rime, probe_sid, actions);
        self.sync_page_size_if_changed(paths);
        let Some(lib) = rime.as_ref() else {
            return false;
        };
        if !self.enabled_flag {
            return false;
        }

        let has_mod = (state & (MOD_CONTROL_MASK | MOD_MOD1_MASK | MOD_SUPER_MASK)) != 0;
        let sid = self.ensure_session(lib, probe_sid);
        let has_standalone = !self.standalone_candidates.is_empty();
        let mut composing = lib.is_composing(sid);
        let ps = self.effective_page_size();

        if (has_standalone || composing)
            && (KEY_KB_LUT_SELECT_BASE..=KEY_KB_LUT_SELECT_MAX).contains(&keyval)
        {
            let slot = (keyval - KEY_KB_LUT_SELECT_BASE) as usize;
            if slot < ps {
                return self.select_slot_with_override(paths, recorder, lib, sid, slot, "slot", actions);
            }
            return false;
        }

        if (has_standalone || composing)
            && let Some(slot) = resolve_digit_lut_slot(keyval, keycode, state, ps, false)
        {
            return self.select_slot_with_override(paths, recorder, lib, sid, slot, "slot", actions);
        }

        if (has_standalone || composing) && !has_mod {
            if keyval == KEY_BACKSPACE && (self.last_input_was_swipe || has_standalone) {
                self.reject_pending_trace(paths, recorder, "cancel_pending");
                if composing {
                    lib.clear_composition(sid);
                }
                self.clear_swipe_flags();
                hide_all_actions(actions);
                return true;
            }
            if keyval == KEY_PAGE_DOWN || keyval == KEY_KP_PAGE_DOWN {
                self.on_page_down(paths, recorder, Some(lib), probe_sid, actions);
                return true;
            }
            if keyval == KEY_PAGE_UP || keyval == KEY_KP_PAGE_UP {
                self.on_page_up(paths, recorder, Some(lib), probe_sid, actions);
                return true;
            }
            if keyval == KEY_SPACE
                && (has_standalone
                    || self.swipe_override_page0.is_some()
                    || self.window_offset > 0
                    || self.ime_expanded)
            {
                return self.select_slot_with_override(paths, recorder, lib, sid, 0, "space", actions);
            }
            if keyval == KEY_ESCAPE {
                self.reject_pending_trace(paths, recorder, "cancel_pending");
                if composing {
                    lib.clear_composition(sid);
                }
                self.clear_swipe_flags();
                hide_all_actions(actions);
                return true;
            }
            if keyval == KEY_RETURN || keyval == KEY_KP_ENTER {
                if has_standalone {
                    return self.select_slot_with_override(paths, recorder, lib, sid, 0, "enter", actions);
                }
                let raw_txt = lib.get_input(sid);
                self.accept_pending_trace(paths, recorder, &raw_txt, None, "enter");
                lib.clear_composition(sid);
                self.clear_swipe_flags();
                hide_all_actions(actions);
                if !raw_txt.is_empty() {
                    self.last_swipe_committed_ascii = is_ascii_word(&raw_txt);
                    actions.push(UiAction::CommitText(raw_txt));
                }
                return true;
            }
        }

        if has_standalone && !has_mod && (0x21..=0x7E).contains(&keyval) {
            let _ = self.select_slot_with_override(paths, recorder, lib, sid, 0, "passthrough", actions);
            self.last_committed_trace_id = None;
            composing = false;
        }

        if !composing {
            self.last_swipe_committed_ascii = false;
            if !has_mod && keyval == KEY_BACKSPACE && self.last_committed_trace_id.is_some() {
                self.reject_last_committed_trace(paths, recorder);
                return false;
            }
            if !has_mod && !matches!(keyval, KEY_SHIFT_L | KEY_SHIFT_R | KEY_CAPS_LOCK) {
                self.last_committed_trace_id = None;
            }
            if has_mod || !(0x21..=0x7E).contains(&keyval) {
                return false;
            }
        }

        self.last_committed_trace_id = None;
        let mut rime_mask = 0i32;
        if (state & MOD_SHIFT_MASK) != 0 {
            rime_mask |= 1 << 0;
        }
        if (state & MOD_CONTROL_MASK) != 0 {
            rime_mask |= 1 << 2;
        }
        if (state & MOD_MOD1_MASK) != 0 {
            rime_mask |= 1 << 3;
        }
        let handled = lib.process_key(sid, keyval as i32, rime_mask);
        if handled {
            self.clear_swipe_flags();
        }
        self.flush_commit_and_ui(paths, recorder, lib, sid, actions);
        handled
    }
}

pub struct EnglishEngineInstance {
    pub id: u32,
    pub path: String,
    page_size_mtime_ns: i64,
    pub max_styled_page_size: usize,
    pub ime_expanded: bool,
    pub session: EnglishSwipeSession,
    pub sensitive_context: bool,
    pub content_purpose: u32,
    pending_trace_id: Option<String>,
    last_committed_trace_id: Option<String>,
    pub active_swipe_token: Option<u64>,
    pub composition_seq: u64,
}

impl EnglishEngineInstance {
    pub fn new(id: u32, path: String) -> Self {
        Self {
            id,
            path,
            page_size_mtime_ns: -1,
            max_styled_page_size: STEAM_OSK_PAGE_SIZE,
            ime_expanded: false,
            session: EnglishSwipeSession::new(STEAM_OSK_PAGE_SIZE),
            sensitive_context: false,
            content_purpose: 0,
            pending_trace_id: None,
            last_committed_trace_id: None,
            active_swipe_token: None,
            composition_seq: 1,
        }
    }

    #[inline]
    pub fn effective_page_size(&self) -> usize {
        if self.ime_expanded && self.max_styled_page_size >= STEAM_OSK_STYLED_PAGE_SIZE {
            STEAM_OSK_STYLED_PAGE_SIZE
        } else {
            STEAM_OSK_PAGE_SIZE
        }
    }

    pub fn set_ime_expanded(&mut self, expanded: bool) {
        self.ime_expanded = expanded && self.max_styled_page_size >= STEAM_OSK_STYLED_PAGE_SIZE;
        let ps = self.effective_page_size();
        self.session.set_page_size(ps);
    }

    pub fn apply_resolved_page_size(&mut self, page_size: usize) {
        self.max_styled_page_size = page_size.max(1);
        if self.max_styled_page_size < STEAM_OSK_STYLED_PAGE_SIZE {
            self.ime_expanded = false;
        }
        let ps = self.effective_page_size();
        self.session.set_page_size(ps);
    }

    pub fn sync_page_size_if_changed(&mut self, paths: &KBPaths) {
        let Some(fp) = state_file_fingerprint(paths) else {
            if self.page_size_mtime_ns != -2 {
                self.page_size_mtime_ns = -2;
                self.apply_resolved_page_size(STEAM_OSK_PAGE_SIZE);
            }
            return;
        };
        if fp == self.page_size_mtime_ns {
            return;
        }
        self.page_size_mtime_ns = fp;
        let cfg = load_state(paths);
        self.apply_resolved_page_size(resolve_osk_lookup_page_size(&cfg));
    }

    pub fn bump_composition_seq(&mut self) -> u64 {
        self.composition_seq = self.composition_seq.saturating_add(1);
        self.composition_seq
    }

    pub fn has_live_composition(&self) -> bool {
        self.session.has_menu()
    }

    pub fn clear_trace_tracking(&mut self) {
        self.pending_trace_id = None;
        self.last_committed_trace_id = None;
    }

    pub fn attach_recorded_trace(&mut self, trace_id: Option<String>) {
        self.pending_trace_id = trace_id;
        self.last_committed_trace_id = None;
    }

    fn accept_pending_trace(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        chosen: &str,
        slot: Option<i64>,
        via: &str,
    ) {
        let Some(tid) = self.pending_trace_id.take() else { return };
        let clean = chosen.trim();
        let empty = HashMap::new();
        let sk = resolve_accepted_skeleton(clean, &empty, "");
        recorder.update_trace_outcome(
            paths,
            &tid,
            if clean.is_empty() { None } else { Some(clean.to_string()) },
            if sk.is_empty() { None } else { Some(sk) },
            slot,
            Some(via.to_string()),
            None,
        );
        self.last_committed_trace_id = Some(tid);
    }

    pub fn rollback_owned_swipe(
        &mut self,
        token: u64,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        actions: &mut Vec<UiAction>,
    ) -> bool {
        if self.active_swipe_token != Some(token) {
            return false;
        }
        self.active_swipe_token = None;
        self.bump_composition_seq();
        self.reject_pending_trace(paths, recorder, "canceled_panel");
        self.set_ime_expanded(false);
        self.session.reset();
        hide_all_actions(actions);
        true
    }

    pub fn current_composition_tokens(&self) -> Vec<String> {
        let pw = self.session.pending_word();
        if pw.trim().is_empty() {
            Vec::new()
        } else {
            vec![pw.trim().to_string()]
        }
    }

    fn reject_pending_trace(&mut self, paths: &KBPaths, recorder: &AsyncTraceRecorder, via: &str) {
        let tid = self.pending_trace_id.take();
        self.clear_trace_tracking();
        if let Some(tid) = tid {
            recorder.update_trace_outcome(paths, &tid, None, None, None, Some(via.to_string()), Some(true));
        }
    }

    fn reject_last_committed_trace(&mut self, paths: &KBPaths, recorder: &AsyncTraceRecorder) {
        if let Some(tid) = self.last_committed_trace_id.take() {
            recorder.update_trace_outcome(paths, &tid, None, None, None, None, Some(true));
        }
    }

    pub fn render_lookup(&self, actions: &mut Vec<UiAction>) {
        actions.push(UiAction::HidePreedit);
        actions.push(UiAction::HideAuxiliary);
        let (entries, cursor_pos) = self.session.lookup_window();
        if entries.is_empty() {
            actions.push(UiAction::HideLookupTable);
            return;
        }
        actions.push(UiAction::UpdateLookupTable {
            page_size: self.session.page_size as u32,
            cursor_pos,
            entries,
            visible: true,
        });
    }

    pub fn apply_english_swipe(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        candidates: &[String],
        actions: &mut Vec<UiAction>,
    ) -> String {
        self.sync_page_size_if_changed(paths);
        self.bump_composition_seq();
        let prev_idx = self.session.window_offset as i64;
        self.set_ime_expanded(false);
        let (auto_commit, entries, _cursor) = self.session.begin_swipe(candidates);
        if !auto_commit.is_empty() {
            self.accept_pending_trace(paths, recorder, &auto_commit, Some(prev_idx), "next_swipe");
            actions.push(UiAction::CommitText(auto_commit));
        }
        if !entries.is_empty() {
            self.render_lookup(actions);
        } else {
            hide_all_actions(actions);
        }
        self.session.pending_word()
    }

    pub fn apply_english_swipe_without_flushing_prior(
        &mut self,
        candidates: &[String],
        actions: &mut Vec<UiAction>,
    ) -> String {
        self.bump_composition_seq();
        self.set_ime_expanded(false);
        self.session.candidates.clear();
        self.session.window_offset = 0;
        let (_auto_commit, entries, _cursor) = self.session.begin_swipe(candidates);
        if !entries.is_empty() {
            self.render_lookup(actions);
        } else {
            hide_all_actions(actions);
        }
        self.session.pending_word()
    }

    fn select_slot(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        slot: usize,
        via: &str,
        actions: &mut Vec<UiAction>,
    ) -> bool {
        let actual_idx = (self.session.window_offset + slot) as i64;
        let Some(commit_str) = self.session.select_slot_on_page(slot) else {
            return false;
        };
        self.set_ime_expanded(false);
        self.accept_pending_trace(paths, recorder, &commit_str, Some(actual_idx), via);
        hide_all_actions(actions);
        if !commit_str.is_empty() {
            actions.push(UiAction::CommitText(commit_str));
        }
        true
    }

    pub fn on_set_content_type(&mut self, purpose: u32, hints: u32) {
        self.sensitive_context = is_ibus_content_sensitive(purpose, hints);
        self.content_purpose = purpose;
    }

    pub fn on_enable(&mut self, actions: &mut Vec<UiAction>) {
        self.active_swipe_token = None;
        self.bump_composition_seq();
        self.set_ime_expanded(false);
        self.session.reset();
        self.clear_trace_tracking();
        hide_all_actions(actions);
        actions.push(UiAction::RegisterProperties {
            has_simp_toggle: false,
            simplified: true,
        });
    }

    pub fn on_focus_in(&mut self, actions: &mut Vec<UiAction>) {
        self.set_ime_expanded(false);
        self.session.window_offset = 0;
        actions.push(UiAction::RegisterProperties {
            has_simp_toggle: false,
            simplified: true,
        });
    }

    pub fn on_disable(&mut self, actions: &mut Vec<UiAction>) {
        self.active_swipe_token = None;
        self.bump_composition_seq();
        self.sensitive_context = false;
        self.content_purpose = 0;
        self.clear_trace_tracking();
        self.set_ime_expanded(false);
        self.session.reset();
        hide_all_actions(actions);
    }

    pub fn on_focus_out_or_reset(&mut self, actions: &mut Vec<UiAction>) {
        self.active_swipe_token = None;
        self.bump_composition_seq();
        self.clear_trace_tracking();
        self.set_ime_expanded(false);
        self.session.reset();
        hide_all_actions(actions);
    }

    pub fn on_candidate_clicked(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        index: u32,
        actions: &mut Vec<UiAction>,
    ) {
        self.sync_page_size_if_changed(paths);
        self.active_swipe_token = None;
        self.bump_composition_seq();
        let ps = self.session.page_size.max(1);
        if self.session.has_menu() {
            let _ = self.select_slot(
                paths,
                recorder,
                (index as usize) % ps,
                "slot",
                actions,
            );
        }
    }

    pub fn on_page_up(&mut self, actions: &mut Vec<UiAction>) {
        if self.session.change_page(true) {
            self.render_lookup(actions);
        }
    }

    pub fn on_page_down(&mut self, actions: &mut Vec<UiAction>) {
        if self.session.change_page(false) {
            self.render_lookup(actions);
        }
    }

    pub fn on_process_key_event(
        &mut self,
        paths: &KBPaths,
        recorder: &AsyncTraceRecorder,
        keyval: u32,
        keycode: u32,
        state: u32,
        actions: &mut Vec<UiAction>,
    ) -> bool {
        if matches!(keyval, KEY_KB_IME_EXPAND_OFF | KEY_KB_IME_EXPAND_ON) {
            if (state & MOD_RELEASE_MASK) != 0 {
                return true;
            }
            self.sync_page_size_if_changed(paths);
            if keyval == KEY_KB_IME_EXPAND_ON {
                if self.session.has_menu()
                    && self.max_styled_page_size >= STEAM_OSK_STYLED_PAGE_SIZE
                {
                    self.set_ime_expanded(true);
                    self.render_lookup(actions);
                } else {
                    self.set_ime_expanded(false);
                }
                return true;
            }
            self.set_ime_expanded(false);
            if self.session.has_menu() {
                self.render_lookup(actions);
            }
            return true;
        }

        if (state & MOD_RELEASE_MASK) != 0 {
            return false;
        }
        self.sync_page_size_if_changed(paths);
        self.active_swipe_token = None;
        self.bump_composition_seq();
        if !self.session.has_menu()
            && !self.session.after_committed_word
            && self.last_committed_trace_id.is_none()
        {
            return false;
        }
        let ps = self.effective_page_size();
        if self.session.has_menu() && (KEY_KB_LUT_SELECT_BASE..=KEY_KB_LUT_SELECT_MAX).contains(&keyval) {
            let slot = (keyval - KEY_KB_LUT_SELECT_BASE) as usize;
            if slot < ps {
                return self.select_slot(paths, recorder, slot, "slot", actions);
            }
            return false;
        }
        if self.session.has_menu()
            && let Some(slot) = resolve_digit_lut_slot(keyval, keycode, state, ps, true)
        {
            return self.select_slot(paths, recorder, slot, "slot", actions);
        }

        let has_mod = (state & (MOD_CONTROL_MASK | MOD_MOD1_MASK | MOD_SUPER_MASK)) != 0;

        if self.session.has_menu() && !has_mod {
            if keyval == KEY_PAGE_DOWN || keyval == KEY_KP_PAGE_DOWN {
                if self.session.change_page(false) {
                    self.render_lookup(actions);
                }
                return true;
            }
            if keyval == KEY_PAGE_UP || keyval == KEY_KP_PAGE_UP {
                if self.session.change_page(true) {
                    self.render_lookup(actions);
                }
                return true;
            }
            if keyval == KEY_SPACE {
                let slot_idx = self.session.window_offset as i64;
                let commit_str = self.session.commit_on_space();
                self.set_ime_expanded(false);
                hide_all_actions(actions);
                if let Some(c) = commit_str
                    && !c.is_empty()
                {
                    self.accept_pending_trace(paths, recorder, &c, Some(slot_idx), "space");
                    actions.push(UiAction::CommitText(c));
                }
                return true;
            }
            if keyval == KEY_BACKSPACE || keyval == KEY_ESCAPE {
                self.reject_pending_trace(paths, recorder, "cancel_pending");
                self.session.cancel_pending();
                self.set_ime_expanded(false);
                hide_all_actions(actions);
                return true;
            }
            if !matches!(keyval, KEY_SHIFT_L | KEY_SHIFT_R | KEY_CAPS_LOCK) {
                let flushed_idx = self.session.window_offset as i64;
                let flushed = self.session.flush_before_passthrough_key();
                self.set_ime_expanded(false);
                hide_all_actions(actions);
                if !flushed.is_empty() {
                    self.accept_pending_trace(paths, recorder, &flushed, Some(flushed_idx), "passthrough");
                    self.last_committed_trace_id = None;
                    actions.push(UiAction::CommitText(flushed));
                }
                return false;
            }
        }

        if !has_mod && keyval == KEY_BACKSPACE && self.last_committed_trace_id.is_some() {
            self.reject_last_committed_trace(paths, recorder);
        }
        if !has_mod && !matches!(keyval, KEY_SHIFT_L | KEY_SHIFT_R | KEY_CAPS_LOCK) {
            self.session.after_committed_word = false;
            self.last_committed_trace_id = None;
        }
        false
    }
}
