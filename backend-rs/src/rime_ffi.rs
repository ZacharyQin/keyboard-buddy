use crate::paths::VERSION;
use crate::swipe::DecodedCandidate;
use std::collections::{HashMap, HashSet};
use std::ffi::{CStr, CString, c_char, c_double, c_int, c_void};
use std::mem::{size_of, zeroed};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

pub const STEAM_OSK_PAGE_SIZE: usize = 5;
pub const STEAM_OSK_STYLED_PAGE_SIZE: usize = 30;
pub type RimeSessionId = usize;
pub type RimeBool = c_int;

static RIME_SETUP_CALLED: AtomicBool = AtomicBool::new(false);

#[repr(C)]
pub struct RimeTraits {
    pub data_size: c_int,
    pub shared_data_dir: *const c_char,
    pub user_data_dir: *const c_char,
    pub distribution_name: *const c_char,
    pub distribution_code_name: *const c_char,
    pub distribution_version: *const c_char,
    pub app_name: *const c_char,
    pub modules: *const *const c_char,
    pub min_log_level: c_int,
    pub log_dir: *const c_char,
    pub prebuilt_data_dir: *const c_char,
    pub staging_dir: *const c_char,
}

#[repr(C)]
pub struct RimeComposition {
    pub length: c_int,
    pub cursor_pos: c_int,
    pub sel_start: c_int,
    pub sel_end: c_int,
    pub preedit: *const c_char,
}

#[repr(C)]
pub struct RimeCandidate {
    pub text: *const c_char,
    pub comment: *const c_char,
    pub reserved: *mut c_void,
}

#[repr(C)]
pub struct RimeCandidateListIterator {
    pub ptr: *mut c_void,
    pub index: c_int,
    pub candidate: RimeCandidate,
}

#[repr(C)]
pub struct RimeMenu {
    pub page_size: c_int,
    pub page_no: c_int,
    pub is_last_page: RimeBool,
    pub highlighted_candidate_index: c_int,
    pub num_candidates: c_int,
    pub candidates: *const RimeCandidate,
    pub select_keys: *const c_char,
}

#[repr(C)]
pub struct RimeCommit {
    pub data_size: c_int,
    pub text: *const c_char,
}

#[repr(C)]
pub struct RimeContext {
    pub data_size: c_int,
    pub composition: RimeComposition,
    pub menu: RimeMenu,
    pub commit_text_preview: *const c_char,
    pub select_labels: *const *const c_char,
}

#[repr(C)]
pub struct RimeStatus {
    pub data_size: c_int,
    pub schema_id: *const c_char,
    pub schema_name: *const c_char,
    pub is_disabled: RimeBool,
    pub is_composing: RimeBool,
    pub is_ascii_mode: RimeBool,
    pub is_full_shape: RimeBool,
    pub is_simplified: RimeBool,
    pub is_traditional: RimeBool,
    pub is_ascii_punct: RimeBool,
}

#[repr(C)]
pub struct RimeSchemaListItem {
    pub schema_id: *const c_char,
    pub name: *const c_char,
    pub reserved: *mut c_void,
}

#[repr(C)]
pub struct RimeSchemaList {
    pub size: usize,
    pub list: *const RimeSchemaListItem,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct RimeStringSlice {
    pub s: *const c_char,
    pub length: usize,
}

pub type RimeNotificationHandler =
    Option<unsafe extern "C" fn(*mut c_void, RimeSessionId, *const c_char, *const c_char)>;

#[repr(C)]
pub struct RimeApi {
    pub data_size: c_int,
    pub setup: Option<unsafe extern "C" fn(*mut RimeTraits)>,
    pub set_notification_handler: Option<unsafe extern "C" fn(RimeNotificationHandler, *mut c_void)>,
    pub initialize: Option<unsafe extern "C" fn(*mut RimeTraits)>,
    pub finalize: Option<unsafe extern "C" fn()>,
    pub start_maintenance: Option<unsafe extern "C" fn(RimeBool) -> RimeBool>,
    pub is_maintenance_mode: Option<unsafe extern "C" fn() -> RimeBool>,
    pub join_maintenance_thread: Option<unsafe extern "C" fn()>,
    pub deployer_initialize: Option<unsafe extern "C" fn(*mut RimeTraits)>,
    pub prebuild: Option<unsafe extern "C" fn() -> RimeBool>,
    pub deploy: Option<unsafe extern "C" fn() -> RimeBool>,
    pub deploy_schema: Option<unsafe extern "C" fn(*const c_char) -> RimeBool>,
    pub deploy_config_file: Option<unsafe extern "C" fn(*const c_char, *const c_char) -> RimeBool>,
    pub sync_user_data: Option<unsafe extern "C" fn() -> RimeBool>,
    pub create_session: Option<unsafe extern "C" fn() -> RimeSessionId>,
    pub find_session: Option<unsafe extern "C" fn(RimeSessionId) -> RimeBool>,
    pub destroy_session: Option<unsafe extern "C" fn(RimeSessionId) -> RimeBool>,
    pub cleanup_stale_sessions: Option<unsafe extern "C" fn()>,
    pub cleanup_all_sessions: Option<unsafe extern "C" fn()>,
    pub process_key: Option<unsafe extern "C" fn(RimeSessionId, c_int, c_int) -> RimeBool>,
    pub commit_composition: Option<unsafe extern "C" fn(RimeSessionId) -> RimeBool>,
    pub clear_composition: Option<unsafe extern "C" fn(RimeSessionId)>,
    pub get_commit: Option<unsafe extern "C" fn(RimeSessionId, *mut RimeCommit) -> RimeBool>,
    pub free_commit: Option<unsafe extern "C" fn(*mut RimeCommit) -> RimeBool>,
    pub get_context: Option<unsafe extern "C" fn(RimeSessionId, *mut RimeContext) -> RimeBool>,
    pub free_context: Option<unsafe extern "C" fn(*mut RimeContext) -> RimeBool>,
    pub get_status: Option<unsafe extern "C" fn(RimeSessionId, *mut RimeStatus) -> RimeBool>,
    pub free_status: Option<unsafe extern "C" fn(*mut RimeStatus) -> RimeBool>,
    pub set_option: Option<unsafe extern "C" fn(RimeSessionId, *const c_char, RimeBool)>,
    pub get_option: Option<unsafe extern "C" fn(RimeSessionId, *const c_char) -> RimeBool>,
    pub set_property: Option<unsafe extern "C" fn(RimeSessionId, *const c_char, *const c_char)>,
    pub get_property: Option<unsafe extern "C" fn(RimeSessionId, *const c_char, *mut c_char, usize) -> RimeBool>,
    pub get_schema_list: Option<unsafe extern "C" fn(*mut RimeSchemaList) -> RimeBool>,
    pub free_schema_list: Option<unsafe extern "C" fn(*mut RimeSchemaList)>,
    pub get_current_schema: Option<unsafe extern "C" fn(RimeSessionId, *mut c_char, usize) -> RimeBool>,
    pub select_schema: Option<unsafe extern "C" fn(RimeSessionId, *const c_char) -> RimeBool>,
    pub schema_open: Option<unsafe extern "C" fn(*const c_char, *mut c_void) -> RimeBool>,
    pub config_open: Option<unsafe extern "C" fn(*const c_char, *mut c_void) -> RimeBool>,
    pub config_close: Option<unsafe extern "C" fn(*mut c_void) -> RimeBool>,
    pub config_get_bool: Option<unsafe extern "C" fn(*mut c_void, *const c_char, *mut RimeBool) -> RimeBool>,
    pub config_get_int: Option<unsafe extern "C" fn(*mut c_void, *const c_char, *mut c_int) -> RimeBool>,
    pub config_get_double: Option<unsafe extern "C" fn(*mut c_void, *const c_char, *mut c_double) -> RimeBool>,
    pub config_get_string: Option<unsafe extern "C" fn(*mut c_void, *const c_char, *mut c_char, usize) -> RimeBool>,
    pub config_get_cstring: Option<unsafe extern "C" fn(*mut c_void, *const c_char) -> *const c_char>,
    pub config_update_signature: Option<unsafe extern "C" fn(*mut c_void, *const c_char) -> RimeBool>,
    pub config_begin_map: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_char) -> RimeBool>,
    pub config_next: Option<unsafe extern "C" fn(*mut c_void) -> RimeBool>,
    pub config_end: Option<unsafe extern "C" fn(*mut c_void)>,
    pub simulate_key_sequence: Option<unsafe extern "C" fn(RimeSessionId, *const c_char) -> RimeBool>,
    pub register_module: Option<unsafe extern "C" fn(*mut c_void) -> RimeBool>,
    pub find_module: Option<unsafe extern "C" fn(*const c_char) -> *mut c_void>,
    pub run_task: Option<unsafe extern "C" fn(*const c_char) -> RimeBool>,
    pub get_shared_data_dir: Option<unsafe extern "C" fn() -> *const c_char>,
    pub get_user_data_dir: Option<unsafe extern "C" fn() -> *const c_char>,
    pub get_sync_dir: Option<unsafe extern "C" fn() -> *const c_char>,
    pub get_user_id: Option<unsafe extern "C" fn() -> *const c_char>,
    pub get_user_data_sync_dir: Option<unsafe extern "C" fn(*mut c_char, usize)>,
    pub config_init: Option<unsafe extern "C" fn(*mut c_void) -> RimeBool>,
    pub config_load_string: Option<unsafe extern "C" fn(*mut c_void, *const c_char) -> RimeBool>,
    pub config_set_bool: Option<unsafe extern "C" fn(*mut c_void, *const c_char, RimeBool) -> RimeBool>,
    pub config_set_int: Option<unsafe extern "C" fn(*mut c_void, *const c_char, c_int) -> RimeBool>,
    pub config_set_double: Option<unsafe extern "C" fn(*mut c_void, *const c_char, c_double) -> RimeBool>,
    pub config_set_string: Option<unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> RimeBool>,
    pub config_get_item: Option<unsafe extern "C" fn(*mut c_void, *const c_char, *mut c_void) -> RimeBool>,
    pub config_set_item: Option<unsafe extern "C" fn(*mut c_void, *const c_char, *mut c_void) -> RimeBool>,
    pub config_clear: Option<unsafe extern "C" fn(*mut c_void, *const c_char) -> RimeBool>,
    pub config_create_list: Option<unsafe extern "C" fn(*mut c_void, *const c_char) -> RimeBool>,
    pub config_create_map: Option<unsafe extern "C" fn(*mut c_void, *const c_char) -> RimeBool>,
    pub config_list_size: Option<unsafe extern "C" fn(*mut c_void, *const c_char) -> usize>,
    pub config_begin_list: Option<unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_char) -> RimeBool>,
    pub get_input: Option<unsafe extern "C" fn(RimeSessionId) -> *const c_char>,
    pub get_caret_pos: Option<unsafe extern "C" fn(RimeSessionId) -> usize>,
    pub select_candidate: Option<unsafe extern "C" fn(RimeSessionId, usize) -> RimeBool>,
    pub get_version: Option<unsafe extern "C" fn() -> *const c_char>,
    pub set_caret_pos: Option<unsafe extern "C" fn(RimeSessionId, usize)>,
    pub select_candidate_on_current_page: Option<unsafe extern "C" fn(RimeSessionId, usize) -> RimeBool>,
    pub candidate_list_begin: Option<unsafe extern "C" fn(RimeSessionId, *mut c_void) -> RimeBool>,
    pub candidate_list_next: Option<unsafe extern "C" fn(*mut c_void) -> RimeBool>,
    pub candidate_list_end: Option<unsafe extern "C" fn(*mut c_void)>,
    pub user_config_open: Option<unsafe extern "C" fn(*const c_char, *mut c_void) -> RimeBool>,
    pub candidate_list_from_index: Option<unsafe extern "C" fn(RimeSessionId, *mut c_void, c_int) -> RimeBool>,
    pub get_prebuilt_data_dir: Option<unsafe extern "C" fn() -> *const c_char>,
    pub get_staging_dir: Option<unsafe extern "C" fn() -> *const c_char>,
    pub commit_proto: Option<unsafe extern "C" fn(RimeSessionId, *mut c_void)>,
    pub context_proto: Option<unsafe extern "C" fn(RimeSessionId, *mut c_void)>,
    pub status_proto: Option<unsafe extern "C" fn(RimeSessionId, *mut c_void)>,
    pub get_state_label: Option<unsafe extern "C" fn(RimeSessionId, *const c_char, RimeBool) -> *const c_char>,
    pub delete_candidate: Option<unsafe extern "C" fn(RimeSessionId, usize) -> RimeBool>,
    pub delete_candidate_on_current_page: Option<unsafe extern "C" fn(RimeSessionId, usize) -> RimeBool>,
    pub get_state_label_abbreviated:
        Option<unsafe extern "C" fn(RimeSessionId, *const c_char, RimeBool, RimeBool) -> RimeStringSlice>,
    pub set_input: Option<unsafe extern "C" fn(RimeSessionId, *const c_char) -> RimeBool>,
    pub get_shared_data_dir_s: Option<unsafe extern "C" fn(*mut c_char, usize)>,
    pub get_user_data_dir_s: Option<unsafe extern "C" fn(*mut c_char, usize)>,
    pub get_prebuilt_data_dir_s: Option<unsafe extern "C" fn(*mut c_char, usize)>,
    pub get_staging_dir_s: Option<unsafe extern "C" fn(*mut c_char, usize)>,
    pub get_sync_dir_s: Option<unsafe extern "C" fn(*mut c_char, usize)>,
    pub highlight_candidate: Option<unsafe extern "C" fn(RimeSessionId, usize) -> RimeBool>,
    pub highlight_candidate_on_current_page: Option<unsafe extern "C" fn(RimeSessionId, usize) -> RimeBool>,
    pub change_page: Option<unsafe extern "C" fn(RimeSessionId, RimeBool) -> RimeBool>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CandidateItem {
    pub text: String,
    pub comment: String,
}

#[derive(Clone, Debug)]
pub struct ContextSnapshot {
    pub is_composing: bool,
    pub preedit: String,
    pub cursor_pos: i32,
    pub page_size: usize,
    pub page_no: usize,
    pub is_last_page: bool,
    pub highlighted_index: usize,
    pub candidates: Vec<CandidateItem>,
}

unsafe fn cstr_to_string(ptr: *const c_char) -> String {
    if ptr.is_null() {
        String::new()
    } else {
        unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned()
    }
}

pub struct RimeLibrary {
    _handle: *mut c_void,
    api: *const RimeApi,
    keepalive: Vec<CString>,
    initialized: bool,
}

unsafe impl Send for RimeLibrary {}

impl RimeLibrary {
    pub fn open(so_path: &Path) -> Result<Self, String> {
        let c_path = CString::new(so_path.to_string_lossy().as_bytes())
            .map_err(|_| "Invalid librime.so path".to_string())?;
        let handle = unsafe { libc::dlopen(c_path.as_ptr(), libc::RTLD_NOW | libc::RTLD_GLOBAL) };
        if handle.is_null() {
            let err = unsafe { cstr_to_string(libc::dlerror()) };
            return Err(format!("dlopen librime.so failed: {err}"));
        }
        let sym_name = CString::new("rime_get_api").unwrap();
        let sym = unsafe { libc::dlsym(handle, sym_name.as_ptr()) };
        if sym.is_null() {
            return Err("rime_get_api symbol missing".into());
        }
        let get_api: unsafe extern "C" fn() -> *const RimeApi = unsafe { std::mem::transmute(sym) };
        let api = unsafe { get_api() };
        if api.is_null() {
            return Err("rime_get_api() returned NULL".into());
        }
        Ok(Self {
            _handle: handle,
            api,
            keepalive: Vec::new(),
            initialized: false,
        })
    }

    #[cfg(test)]
    pub fn api_ptr_for_test(&self) -> *const RimeApi {
        self.api
    }

    #[cfg(test)]
    pub fn from_static_api_for_test(api: &'static RimeApi) -> Self {
        Self {
            _handle: std::ptr::null_mut(),
            api: api as *const RimeApi,
            keepalive: Vec::new(),
            initialized: false,
        }
    }

    pub fn initialize(&mut self, shared_data_dir: &Path, user_data_dir: &Path, app_name: &str) {
        let _ = std::fs::create_dir_all(shared_data_dir);
        let _ = std::fs::create_dir_all(user_data_dir);
        if self.initialized {
            self.finalize();
        }
        let keep = vec![
            CString::new(shared_data_dir.to_string_lossy().as_bytes()).unwrap_or_default(),
            CString::new(user_data_dir.to_string_lossy().as_bytes()).unwrap_or_default(),
            CString::new("Keyboard Buddy").unwrap(),
            CString::new("keyboard-buddy").unwrap(),
            CString::new(VERSION).unwrap(),
            CString::new(app_name).unwrap_or_else(|_| CString::new("rime.keyboard-buddy").unwrap()),
            CString::new("").unwrap(),
        ];
        self.keepalive = keep;

        let mut traits: RimeTraits = unsafe { zeroed() };
        traits.data_size = (size_of::<RimeTraits>() - size_of::<c_int>()) as c_int;
        traits.shared_data_dir = self.keepalive[0].as_ptr();
        traits.user_data_dir = self.keepalive[1].as_ptr();
        traits.distribution_name = self.keepalive[2].as_ptr();
        traits.distribution_code_name = self.keepalive[3].as_ptr();
        traits.distribution_version = self.keepalive[4].as_ptr();
        traits.app_name = self.keepalive[5].as_ptr();
        traits.min_log_level = 2;
        traits.log_dir = self.keepalive[6].as_ptr();

        unsafe {
            let api = &*self.api;
            if !RIME_SETUP_CALLED.swap(true, Ordering::SeqCst)
                && let Some(setup) = api.setup
            {
                setup(&mut traits);
            }
            if let Some(init) = api.initialize {
                init(&mut traits);
            }
        }
        self.initialized = true;
    }

    pub fn finalize(&mut self) {
        if self.initialized {
            unsafe {
                if let Some(fin) = (*self.api).finalize {
                    fin();
                }
            }
            self.initialized = false;
        }
    }

    pub fn version(&self) -> String {
        unsafe {
            (*self.api)
                .get_version
                .map(|f| cstr_to_string(f()))
                .unwrap_or_default()
        }
    }

    pub fn create_session(&self, schema_id: Option<&str>) -> RimeSessionId {
        let sid = unsafe { (*self.api).create_session.map(|f| f()).unwrap_or(0) };
        if sid != 0
            && let Some(sc) = schema_id
            && !sc.is_empty()
        {
            self.select_schema(sid, sc);
        }
        sid
    }

    pub fn ensure_session(&self, sid: RimeSessionId, schema_id: Option<&str>) -> RimeSessionId {
        if sid != 0 {
            let found = unsafe { (*self.api).find_session.map(|f| f(sid) != 0).unwrap_or(false) };
            if found {
                return sid;
            }
        }
        self.create_session(schema_id)
    }

    pub fn destroy_session(&self, sid: RimeSessionId) {
        if sid != 0 {
            unsafe {
                let api = &*self.api;
                if api.find_session.map(|f| f(sid) != 0).unwrap_or(false)
                    && let Some(destroy) = api.destroy_session
                {
                    let _ = destroy(sid);
                }
            }
        }
    }

    pub fn select_schema(&self, sid: RimeSessionId, schema_id: &str) -> bool {
        let Ok(cs) = CString::new(schema_id) else { return false };
        unsafe { (*self.api).select_schema.map(|f| f(sid, cs.as_ptr()) != 0).unwrap_or(false) }
    }

    pub fn current_schema(&self, sid: RimeSessionId) -> String {
        if sid == 0 {
            return String::new();
        }
        let mut buf = [0 as c_char; 128];
        let ok = unsafe {
            (*self.api)
                .get_current_schema
                .map(|f| f(sid, buf.as_mut_ptr(), buf.len()) != 0)
                .unwrap_or(false)
        };
        if !ok {
            return String::new();
        }
        unsafe { cstr_to_string(buf.as_ptr()) }
    }

    pub fn set_simplified(&self, sid: RimeSessionId, simplified: bool) {
        let trad_flag: RimeBool = if simplified { 0 } else { 1 };
        let simp_flag: RimeBool = if simplified { 1 } else { 0 };
        unsafe {
            let api = &*self.api;
            let (Some(get_opt), Some(set_opt)) = (api.get_option, api.set_option) else { return };
            for opt in [c"traditionalization", c"zh_trad", c"s2t"] {
                let cur = if get_opt(sid, opt.as_ptr()) != 0 { 1 } else { 0 };
                if cur != trad_flag {
                    set_opt(sid, opt.as_ptr(), trad_flag);
                }
            }
            let cur_s = if get_opt(sid, c"simplification".as_ptr()) != 0 { 1 } else { 0 };
            if cur_s != simp_flag {
                set_opt(sid, c"simplification".as_ptr(), simp_flag);
            }
        }
    }

    pub fn process_key(&self, sid: RimeSessionId, keyval: i32, mask: i32) -> bool {
        unsafe { (*self.api).process_key.map(|f| f(sid, keyval, mask) != 0).unwrap_or(false) }
    }

    pub fn set_input(&self, sid: RimeSessionId, code: &str) -> bool {
        let Ok(cs) = CString::new(code) else { return false };
        unsafe { (*self.api).set_input.map(|f| f(sid, cs.as_ptr()) != 0).unwrap_or(false) }
    }

    pub fn get_input(&self, sid: RimeSessionId) -> String {
        unsafe { (*self.api).get_input.map(|f| cstr_to_string(f(sid))).unwrap_or_default() }
    }

    pub fn select_candidate_on_page(&self, sid: RimeSessionId, index: usize) -> bool {
        unsafe {
            (*self.api)
                .select_candidate_on_current_page
                .map(|f| f(sid, index) != 0)
                .unwrap_or(false)
        }
    }

    pub fn select_candidate_global(&self, sid: RimeSessionId, global_index: usize) -> bool {
        if sid == 0 {
            return false;
        }
        unsafe {
            (*self.api)
                .select_candidate
                .map(|f| f(sid, global_index) != 0)
                .unwrap_or(false)
        }
    }

    pub fn supports_candidate_list(&self) -> bool {
        unsafe {
            let api = &*self.api;
            (api.candidate_list_from_index.is_some() || api.candidate_list_begin.is_some())
                && api.candidate_list_next.is_some()
        }
    }

    pub fn list_candidates_from(
        &self,
        sid: RimeSessionId,
        start_index: usize,
        max_count: usize,
    ) -> Vec<CandidateItem> {
        if sid == 0 || max_count == 0 {
            return Vec::new();
        }
        unsafe {
            let api = &*self.api;
            let Some(next_fn) = api.candidate_list_next else {
                return Vec::new();
            };
            let mut iter: RimeCandidateListIterator = zeroed();
            let iter_ptr = (&mut iter as *mut RimeCandidateListIterator).cast::<c_void>();
            let mut need_skip = 0usize;
            let started = if let Some(from_fn) = api.candidate_list_from_index {
                let idx_c = c_int::try_from(start_index).unwrap_or(c_int::MAX);
                from_fn(sid, iter_ptr, idx_c) != 0
            } else if let Some(begin_fn) = api.candidate_list_begin {
                need_skip = start_index;
                begin_fn(sid, iter_ptr) != 0
            } else {
                false
            };
            if !started {
                return Vec::new();
            }
            let mut out = Vec::with_capacity(max_count.min(32));
            let mut skipped = 0usize;
            while out.len() < max_count && next_fn(iter_ptr) != 0 {
                if skipped < need_skip {
                    skipped += 1;
                    continue;
                }
                out.push(CandidateItem {
                    text: cstr_to_string(iter.candidate.text),
                    comment: cstr_to_string(iter.candidate.comment),
                });
            }
            if let Some(end_fn) = api.candidate_list_end {
                end_fn(iter_ptr);
            }
            out
        }
    }

    pub fn change_page(&self, sid: RimeSessionId, backward: bool) -> bool {
        unsafe {
            (*self.api)
                .change_page
                .map(|f| f(sid, if backward { 1 } else { 0 }) != 0)
                .unwrap_or(false)
        }
    }

    pub fn clear_composition(&self, sid: RimeSessionId) {
        unsafe {
            if let Some(f) = (*self.api).clear_composition {
                f(sid);
            }
        }
    }

    pub fn commit_composition(&self, sid: RimeSessionId) -> bool {
        unsafe { (*self.api).commit_composition.map(|f| f(sid) != 0).unwrap_or(false) }
    }

    pub fn poll_commit(&self, sid: RimeSessionId) -> Option<String> {
        let mut commit: RimeCommit = unsafe { zeroed() };
        commit.data_size = (size_of::<RimeCommit>() - size_of::<c_int>()) as c_int;
        unsafe {
            let api = &*self.api;
            let get_c = api.get_commit?;
            if get_c(sid, &mut commit) == 0 {
                return None;
            }
            let out = if commit.text.is_null() {
                None
            } else {
                Some(cstr_to_string(commit.text))
            };
            if let Some(free_c) = api.free_commit {
                let _ = free_c(&mut commit);
            }
            out.filter(|s| !s.is_empty())
        }
    }

    pub fn is_composing(&self, sid: RimeSessionId) -> bool {
        let mut st: RimeStatus = unsafe { zeroed() };
        st.data_size = (size_of::<RimeStatus>() - size_of::<c_int>()) as c_int;
        unsafe {
            let api = &*self.api;
            let Some(get_s) = api.get_status else { return false };
            if get_s(sid, &mut st) == 0 {
                return false;
            }
            let comp = st.is_composing != 0;
            if let Some(free_s) = api.free_status {
                let _ = free_s(&mut st);
            }
            comp
        }
    }

    pub fn get_context_snapshot(&self, sid: RimeSessionId) -> ContextSnapshot {
        let mut ctx: RimeContext = unsafe { zeroed() };
        ctx.data_size = (size_of::<RimeContext>() - size_of::<c_int>()) as c_int;
        unsafe {
            let api = &*self.api;
            let Some(get_ctx) = api.get_context else {
                return ContextSnapshot {
                    is_composing: false,
                    preedit: String::new(),
                    cursor_pos: 0,
                    page_size: STEAM_OSK_PAGE_SIZE,
                    page_no: 0,
                    is_last_page: true,
                    highlighted_index: 0,
                    candidates: Vec::new(),
                };
            };
            if get_ctx(sid, &mut ctx) == 0 {
                return ContextSnapshot {
                    is_composing: false,
                    preedit: String::new(),
                    cursor_pos: 0,
                    page_size: STEAM_OSK_PAGE_SIZE,
                    page_no: 0,
                    is_last_page: true,
                    highlighted_index: 0,
                    candidates: Vec::new(),
                };
            }
            let preedit = cstr_to_string(ctx.composition.preedit);
            let n = ctx.menu.num_candidates.max(0) as usize;
            let mut cands = Vec::with_capacity(n);
            if !ctx.menu.candidates.is_null() {
                for i in 0..n {
                    let c = &*ctx.menu.candidates.add(i);
                    cands.push(CandidateItem {
                        text: cstr_to_string(c.text),
                        comment: cstr_to_string(c.comment),
                    });
                }
            }
            let is_comp = ctx.composition.length > 0 || n > 0;
            let ps = if ctx.menu.page_size > 0 { ctx.menu.page_size as usize } else { STEAM_OSK_PAGE_SIZE };
            let snap = ContextSnapshot {
                is_composing: is_comp,
                preedit,
                cursor_pos: ctx.composition.cursor_pos,
                page_size: ps,
                page_no: ctx.menu.page_no.max(0) as usize,
                is_last_page: ctx.menu.is_last_page != 0,
                highlighted_index: ctx.menu.highlighted_candidate_index.max(0) as usize,
                candidates: cands,
            };
            if let Some(free_ctx) = api.free_context {
                let _ = free_ctx(&mut ctx);
            }
            snap
        }
    }
}

impl Drop for RimeLibrary {
    fn drop(&mut self) {
        self.finalize();
    }
}

pub fn is_ascii_word(text: &str) -> bool {
    !text.is_empty() && text.is_ascii() && text.bytes().any(|b| b.is_ascii_alphabetic())
}

pub fn is_ibus_content_sensitive(purpose: u32, hints: u32) -> bool {
    const PURPOSE_PASSWORD: u32 = 8;
    const PURPOSE_PIN: u32 = 9;
    const HINT_HIDDEN_TEXT: u32 = 1 << 7;
    const HINT_PRIVATE: u32 = 1 << 9;
    purpose == PURPOSE_PASSWORD
        || purpose == PURPOSE_PIN
        || (hints & (HINT_HIDDEN_TEXT | HINT_PRIVATE)) != 0
}

pub fn resolve_accepted_skeleton(
    word: &str,
    skeleton_map: &HashMap<String, String>,
    fallback_pinyin: &str,
) -> String {
    let clean = word.trim();
    if clean.is_empty() {
        return String::new();
    }
    if let Some(sk) = skeleton_map.get(clean) {
        return sk.clone();
    }
    if is_ascii_word(clean) {
        return clean.to_ascii_lowercase();
    }
    fallback_pinyin.trim_matches('\'').to_string()
}

pub fn compute_steam_lookup_window(
    candidates: &[CandidateItem],
    page_no: usize,
    is_last_page: bool,
    highlighted_index: usize,
    page_size: usize,
) -> (Vec<String>, u32) {
    if candidates.is_empty() || page_size == 0 {
        return (Vec::new(), 0);
    }
    let offset = page_no * page_size;
    let page_texts: Vec<String> = candidates.iter().take(page_size).map(|c| c.text.clone()).collect();
    let mut entries = vec![String::new(); offset];
    entries.extend(page_texts.iter().cloned());
    if !is_last_page && page_texts.len() < page_size {
        entries.resize(offset + page_size, String::new());
    }
    let hi = highlighted_index.min(page_texts.len().saturating_sub(1));
    (entries, (offset + hi) as u32)
}

#[derive(Clone, Debug)]
pub struct PinyinRerankResult {
    pub best_pinyin: String,
    pub override_page0: Vec<String>,
    pub candidates: Vec<String>,
    pub word_skeletons: HashMap<String, String>,
}

fn count_cjk(s: &str) -> usize {
    s.chars().filter(|&ch| ('\u{4e00}'..='\u{9fff}').contains(&ch)).count()
}

pub fn rerank_pinyin_paths_with_rime<F>(
    rime: &RimeLibrary,
    probe_sid: RimeSessionId,
    active_schema: &str,
    paths: &[DecodedCandidate],
    known_phrase_fn: F,
) -> Option<PinyinRerankResult>
where
    F: Fn(&str) -> bool,
{
    const MAX_LEXICAL_BONUS: f64 = 1.08; // 0.72 + 0.12 * 3
    const RUNNER_UP_WINDOW: f64 = 1.85;

    let mut expanded_paths: Vec<DecodedCandidate> = Vec::with_capacity(8);
    for cand in paths.iter().take(6) {
        if !expanded_paths.iter().any(|x| x.text == cand.text) {
            expanded_paths.push(cand.clone());
        }
        let parts: Vec<&str> = cand.text.trim_matches('\'').split('\'').filter(|p| !p.is_empty()).collect();
        if parts.len() >= 2 {
            for bi in 0..(parts.len() - 1) {
                let left = parts[bi];
                let right = parts[bi + 1];
                // Case A: fan'gan -> fang'an (shift 'g' across apostrophe)
                if left.ends_with('n') && !left.ends_with("ng") && right.starts_with('g') && right.len() >= 2 {
                    let nl = format!("{left}g");
                    let nr = &right[1..];
                    if crate::shuangpin::is_canonical_syllable(&nl) && crate::shuangpin::is_canonical_syllable(nr) {
                        let mut alt = parts.iter().map(|s| (*s).to_string()).collect::<Vec<_>>();
                        alt[bi] = nl;
                        alt[bi + 1] = nr.to_string();
                        let alt_txt = alt.join("'");
                        if !expanded_paths.iter().any(|x| x.text == alt_txt) && expanded_paths.len() < 8 {
                            expanded_paths.push(DecodedCandidate { text: alt_txt, cost: cand.cost + 0.08, ..cand.clone() });
                        }
                    }
                    // Case B: an'gui -> ang'gui (CTC collapsed double 'gg' across syllable boundary)
                    let nl_gg = format!("{left}g");
                    if crate::shuangpin::is_canonical_syllable(&nl_gg) && crate::shuangpin::is_canonical_syllable(right) {
                        let mut alt = parts.iter().map(|s| (*s).to_string()).collect::<Vec<_>>();
                        alt[bi] = nl_gg;
                        let alt_txt = alt.join("'");
                        if !expanded_paths.iter().any(|x| x.text == alt_txt) && expanded_paths.len() < 8 {
                            expanded_paths.push(DecodedCandidate { text: alt_txt, cost: cand.cost + 0.14, ..cand.clone() });
                        }
                    }
                }
            }
        }
    }

    let mut evaluated: Vec<(f64, DecodedCandidate, Vec<String>)> = Vec::with_capacity(8);
    let mut best_fused_so_far = f64::INFINITY;

    for (idx, cand) in expanded_paths.iter().enumerate() {
        let code = cand.text.trim_matches('\'');
        if code.is_empty() {
            continue;
        }
        // Sound acoustic margin pruning: once >=2 candidates are scored, skip impossible tail lattice builds!
        if idx >= 2 && (cand.cost - MAX_LEXICAL_BONUS) > (best_fused_so_far + RUNNER_UP_WINDOW) {
            continue;
        }
        let rime_code = crate::shuangpin::encode_skeleton_for_rime_schema(code, active_schema);
        rime.clear_composition(probe_sid);
        if !rime.set_input(probe_sid, &rime_code) {
            continue;
        }
        let snap = rime.get_context_snapshot(probe_sid);
        let is_last = snap.is_last_page;
        let mut words: Vec<String> = snap
            .candidates
            .into_iter()
            .map(|c| c.text)
            .filter(|t| !t.is_empty())
            .collect();
        if words.is_empty() {
            continue;
        }
        if idx == 0 && !is_last && words.len() < 12 && rime.change_page(probe_sid, false) {
            let snap2 = rime.get_context_snapshot(probe_sid);
            for c in snap2.candidates {
                if !c.text.is_empty() && !words.contains(&c.text) {
                    words.push(c.text);
                }
            }
        }
        let n_syl = code.split('\'').filter(|p| !p.is_empty()).count().max(1);
        let top_cjk = count_cjk(&words[0]);
        let best_page_cjk = words
            .iter()
            .take(STEAM_OSK_PAGE_SIZE)
            .map(|w| count_cjk(w))
            .max()
            .unwrap_or(0);

        let bonus = if n_syl >= 2 {
            if !words[0].is_ascii() && top_cjk >= n_syl {
                if !known_phrase_fn(code) {
                    if n_syl >= 3 { 0.18 } else { 0.26 }
                } else {
                    0.72 + 0.12 * (n_syl.saturating_sub(2).min(3) as f64)
                }
            } else if best_page_cjk >= n_syl {
                0.32
            } else {
                let shortfall = n_syl.saturating_sub(top_cjk.max(1)).max(1);
                -0.52 * (shortfall as f64)
            }
        } else if !words[0].is_ascii() && top_cjk >= 1 {
            0.30
        } else {
            0.0
        };

        let fused_cost = cand.cost - bonus;
        if fused_cost < best_fused_so_far {
            best_fused_so_far = fused_cost;
        }
        evaluated.push((fused_cost, cand.clone(), words));
    }

    rime.clear_composition(probe_sid);
    if evaluated.is_empty() {
        return None;
    }

    evaluated.sort_by(|a, b| {
        a.0.partial_cmp(&b.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1.cost.partial_cmp(&b.1.cost).unwrap_or(std::cmp::Ordering::Equal))
    });

    let (best_fused, best_cand, best_words) = &evaluated[0];
    let mut override_p0: Vec<String> = vec![best_words[0].clone()];
    let mut seen: HashSet<String> = HashSet::new();
    seen.insert(best_words[0].clone());

    let mut alt_added = 0usize;
    for (fused, _cand, words) in evaluated.iter().skip(1) {
        if alt_added >= 3 || (*fused - *best_fused) > RUNNER_UP_WINDOW {
            continue;
        }
        let alt_top = &words[0];
        let in_best_two = best_words.iter().take(2).any(|w| w == alt_top);
        if !in_best_two && seen.insert(alt_top.clone()) {
            override_p0.push(alt_top.clone());
            alt_added += 1;
        }
    }

    for w in best_words.iter().skip(1) {
        if override_p0.len() >= STEAM_OSK_PAGE_SIZE {
            break;
        }
        if seen.insert(w.clone()) {
            override_p0.push(w.clone());
        }
    }

    let mut merged_all = override_p0.clone();
    let mut word_skeletons = HashMap::new();
    for (_fused, cand, words) in &evaluated {
        let sk = cand.text.trim_matches('\'').to_string();
        for w in words {
            if !w.is_empty() && !word_skeletons.contains_key(w) {
                let mapped = if is_ascii_word(w) { w.to_ascii_lowercase() } else { sk.clone() };
                word_skeletons.insert(w.clone(), mapped);
            }
            if seen.insert(w.clone()) {
                merged_all.push(w.clone());
            }
        }
    }
    override_p0.truncate(STEAM_OSK_PAGE_SIZE);
    merged_all.truncate(STEAM_OSK_STYLED_PAGE_SIZE);

    Some(PinyinRerankResult {
        best_pinyin: best_cand.text.trim_matches('\'').to_string(),
        override_page0: override_p0,
        candidates: merged_all,
        word_skeletons,
    })
}

fn dedup_repeats(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev: Option<char> = None;
    for ch in s.chars() {
        if prev != Some(ch) {
            out.push(ch);
            prev = Some(ch);
        }
    }
    out
}

pub fn merge_bilingual_pinyin_candidates(
    reranked: Option<PinyinRerankResult>,
    py_paths: &[DecodedCandidate],
    en_cands: &[DecodedCandidate],
) -> Option<PinyinRerankResult> {
    let eligible_en: Vec<&DecodedCandidate> = en_cands
        .iter()
        .filter(|c| c.text.len() >= 3 && c.text.is_ascii() && c.text.bytes().all(|b| b.is_ascii_alphabetic()))
        .collect();
    if eligible_en.is_empty() {
        return reranked;
    }

    let top_en = eligible_en[0];
    let en_len = (top_en.text.len() as f64).max(3.0);
    let en_norm_spatial = top_en.spatial_cost / en_len;

    let Some(reranked) = reranked.filter(|r| !r.override_page0.is_empty()) else {
        if en_norm_spatial > 1.45 {
            return None;
        }
        let en_words: Vec<String> = eligible_en.iter().take(STEAM_OSK_STYLED_PAGE_SIZE).map(|c| c.text.clone()).collect();
        let word_skeletons = en_words.iter().map(|w| (w.clone(), w.to_ascii_lowercase())).collect();
        let override_page0 = en_words.iter().take(STEAM_OSK_PAGE_SIZE).cloned().collect();
        return Some(PinyinRerankResult {
            best_pinyin: String::new(),
            override_page0,
            candidates: en_words,
            word_skeletons,
        });
    };

    let best_py = py_paths
        .iter()
        .find(|p| p.text.trim_matches('\'') == reranked.best_pinyin)
        .or_else(|| py_paths.first());
    let Some(best_py) = best_py else {
        return Some(reranked);
    };

    let py_letters = best_py.text.replace('\'', "");
    let py_len = (py_letters.len() as f64).max(2.0);
    let py_norm_spatial = best_py.spatial_cost / py_len;

    if en_norm_spatial > 1.32
        || top_en.spatial_cost > best_py.spatial_cost + 2.25
        || en_norm_spatial > py_norm_spatial + 0.38
    {
        return Some(reranked);
    }

    let zh_top = &reranked.override_page0[0];
    let zh_is_ascii = is_ascii_word(zh_top);
    let n_syl = reranked.best_pinyin.split('\'').filter(|p| !p.is_empty()).count().max(1);
    let exact_homograph = top_en.text.eq_ignore_ascii_case(&py_letters);
    let zh_char_len = zh_top.chars().count();
    let zh_coherent = (!zh_is_ascii) && (zh_char_len >= n_syl || n_syl == 1);

    let double_letter_near_homograph = (!exact_homograph)
        && (dedup_repeats(&top_en.text.to_ascii_lowercase()) == dedup_repeats(&py_letters.to_ascii_lowercase()));

    let mut english_takes_slot1 = false;
    if zh_is_ascii {
        english_takes_slot1 = true;
    } else if !exact_homograph {
        if (!zh_coherent) && top_en.spatial_cost <= best_py.spatial_cost + 0.90 {
            english_takes_slot1 = true;
        } else if top_en.spatial_cost + 0.65 < best_py.spatial_cost && en_norm_spatial + 0.11 < py_norm_spatial {
            english_takes_slot1 = true;
        } else if double_letter_near_homograph
            && top_en.prior_cost + 0.35 < best_py.prior_cost
            && top_en.cost <= best_py.cost
        {
            english_takes_slot1 = true;
        }
    }

    let en_word = top_en.text.clone();
    let en_runner = if eligible_en.len() > 1 && eligible_en[1].spatial_cost <= top_en.spatial_cost + 0.85 {
        eligible_en[1].text.clone()
    } else {
        String::new()
    };

    let existing_non_dup: Vec<String> = reranked
        .override_page0
        .iter()
        .filter(|w| {
            !w.eq_ignore_ascii_case(&en_word)
                && (en_runner.is_empty() || !w.eq_ignore_ascii_case(&en_runner))
        })
        .cloned()
        .collect();
    let all_non_dup: Vec<String> = reranked
        .candidates
        .iter()
        .filter(|w| {
            !w.eq_ignore_ascii_case(&en_word)
                && (en_runner.is_empty() || !w.eq_ignore_ascii_case(&en_runner))
        })
        .cloned()
        .collect();

    let mut merged_page0 = Vec::new();
    if english_takes_slot1 {
        merged_page0.push(en_word.clone());
        if let Some(first) = existing_non_dup.first() {
            merged_page0.push(first.clone());
        }
        if !en_runner.is_empty() && merged_page0.len() < STEAM_OSK_PAGE_SIZE {
            merged_page0.push(en_runner.clone());
        }
        for w in existing_non_dup.iter().skip(1) {
            if merged_page0.len() >= STEAM_OSK_PAGE_SIZE {
                break;
            }
            merged_page0.push(w.clone());
        }
    } else {
        if let Some(first) = existing_non_dup.first() {
            merged_page0.push(first.clone());
            merged_page0.push(en_word.clone());
            for w in existing_non_dup.iter().skip(1) {
                if merged_page0.len() >= STEAM_OSK_PAGE_SIZE {
                    break;
                }
                merged_page0.push(w.clone());
            }
        } else {
            merged_page0.push(en_word.clone());
        }
    }
    merged_page0.truncate(STEAM_OSK_PAGE_SIZE);

    let mut merged_all = merged_page0.clone();
    for w in all_non_dup {
        if !merged_all.contains(&w) {
            merged_all.push(w);
        }
    }
    for c in eligible_en.iter().skip(1).take(4) {
        if !merged_all.iter().any(|x| x.eq_ignore_ascii_case(&c.text)) {
            merged_all.push(c.text.clone());
        }
    }
    merged_all.truncate(STEAM_OSK_STYLED_PAGE_SIZE);

    let mut merged_skeletons = reranked.word_skeletons;
    for c in eligible_en.iter().take(5) {
        merged_skeletons.insert(c.text.clone(), c.text.to_ascii_lowercase());
    }

    Some(PinyinRerankResult {
        best_pinyin: reranked.best_pinyin,
        override_page0: merged_page0,
        candidates: merged_all,
        word_skeletons: merged_skeletons,
    })
}
