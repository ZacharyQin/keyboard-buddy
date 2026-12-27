#![allow(unsafe_op_in_unsafe_fn, dead_code)]
//! Lightweight (<1 MB, <0.1 ms) single-letter English collapse and phonetic spell restorer
//! for Paraformer-zh INT8, whose 8,404-token Mandarin vocabulary emits English acronyms and
//! words as spaced single letters (`s d k -> SDK`, `i p h o n -> iPhone`, `s i m d a c k -> Steam Deck`),
//! enhanced with an mtime-cached dynamic overlay from `custom_phrase.txt` and enabled `dict-addon`s.

use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

struct EnLexMaps {
    exact: HashMap<&'static str, &'static str>,
    phonetic_targets: Vec<(&'static str, &'static str)>,
}

#[derive(Clone, Default)]
pub struct DynamicEnOverlay {
    pub exact: HashMap<String, String>,
    pub phonetic_targets: Vec<(String, String)>,
}

fn en_maps() -> &'static EnLexMaps {
    static MAPS: OnceLock<EnLexMaps> = OnceLock::new();
    MAPS.get_or_init(|| {
        let exact_pairs: &[(&str, &str)] = &[
            ("ok", "OK"), ("ai", "AI"), ("ui", "UI"), ("ux", "UX"), ("os", "OS"),
            ("ip", "IP"), ("id", "ID"), ("pc", "PC"), ("vr", "VR"), ("ar", "AR"),
            ("tv", "TV"), ("cd", "CD"), ("pr", "PR"), ("ci", "CI"), ("qa", "QA"),
            ("api", "API"), ("apikey", "API Key"), ("sdk", "SDK"), ("url", "URL"),
            ("uri", "URI"), ("ssh", "SSH"), ("ssl", "SSL"), ("tls", "TLS"),
            ("tcp", "TCP"), ("udp", "UDP"), ("dns", "DNS"), ("vpn", "VPN"),
            ("lan", "LAN"), ("wan", "WAN"), ("nas", "NAS"), ("usb", "USB"),
            ("usbc", "USB-C"), ("hdmi", "HDMI"), ("dp", "DP"), ("ssd", "SSD"),
            ("hdd", "HDD"), ("nvme", "NVMe"), ("cpu", "CPU"), ("gpu", "GPU"),
            ("apu", "APU"), ("npu", "NPU"), ("ram", "RAM"), ("vram", "VRAM"),
            ("rom", "ROM"), ("uma", "UMA"), ("bios", "BIOS"), ("uefi", "UEFI"),
            ("fps", "FPS"), ("tps", "TPS"), ("rpm", "RPM"), ("rpg", "RPG"),
            ("dlc", "DLC"), ("qam", "QAM"), ("osk", "OSK"), ("hud", "HUD"),
            ("hdr", "HDR"), ("sdr", "SDR"), ("vrr", "VRR"), ("tdp", "TDP"),
            ("oled", "OLED"), ("lcd", "LCD"), ("led", "LED"), ("rgb", "RGB"),
            ("dpi", "DPI"), ("ppi", "PPI"), ("asr", "ASR"), ("vad", "VAD"),
            ("tts", "TTS"), ("stt", "STT"), ("llm", "LLM"), ("nlp", "NLP"),
            ("ocr", "OCR"), ("ctc", "CTC"), ("tcn", "TCN"), ("bert", "BERT"),
            ("onnx", "ONNX"), ("simd", "SIMD"), ("avx", "AVX"), ("fma", "FMA"),
            ("dlss", "DLSS"), ("dlss3", "DLSS3"), ("dlss4", "DLSS4"),
            ("fsr", "FSR"), ("fsr2", "FSR2"), ("fsr3", "FSR3"), ("fsr4", "FSR4"),
            ("xess", "XeSS"), ("dxvk", "DXVK"), ("vkd3d", "VKD3D"),
            ("rog", "ROG"), ("ally", "Ally"),
            ("html", "HTML"), ("css", "CSS"), ("dom", "DOM"), ("cdp", "CDP"),
            ("cef", "CEF"), ("json", "JSON"), ("yaml", "YAML"), ("toml", "TOML"),
            ("xml", "XML"), ("sql", "SQL"), ("http", "HTTP"), ("https", "HTTPS"),
            ("rest", "REST"), ("grpc", "gRPC"), ("crud", "CRUD"), ("cli", "CLI"),
            ("gui", "GUI"), ("ide", "IDE"), ("jwt", "JWT"), ("mcp", "MCP"),
            ("pdf", "PDF"), ("csv", "CSV"), ("zip", "ZIP"), ("wav", "WAV"),
            ("png", "PNG"), ("jpg", "JPG"), ("gif", "GIF"), ("svg", "SVG"),
            ("mp3", "MP3"), ("mp4", "MP4"), ("ipv4", "IPv4"), ("ipv6", "IPv6"),
            ("ps4", "PS4"), ("ps5", "PS5"), ("ddr4", "DDR4"), ("ddr5", "DDR5"),
            ("usb3", "USB3"), ("usb4", "USB4"),
            ("gpt", "GPT"), ("gpt4", "GPT-4"), ("wifi", "WiFi"), ("wif", "WiFi"),
            ("waifai", "WiFi"), ("iphone", "iPhone"), ("iphon", "iPhone"),
            ("aifon", "iPhone"), ("ipad", "iPad"), ("ios", "iOS"),
            ("macos", "macOS"), ("mac", "Mac"), ("macbook", "MacBook"),
            ("linux", "Linux"), ("linaks", "Linux"), ("windows", "Windows"),
            ("android", "Android"), ("steam", "Steam"), ("sdim", "Steam"),
            ("deck", "Deck"), ("steamdeck", "Steam Deck"), ("simdeck", "Steam Deck"),
            ("simdack", "Steam Deck"), ("sdimdack", "Steam Deck"),
            ("sdimdek", "Steam Deck"), ("steamos", "SteamOS"),
            ("simos", "SteamOS"), ("decky", "Decky"), ("dacky", "Decky"),
            ("deki", "Decky"), ("proton", "Proton"), ("protondb", "ProtonDB"),
            ("protonge", "Proton-GE"), ("gamescope", "Gamescope"),
            ("geimskop", "Gamescope"), ("mangohud", "MangoHud"),
            ("flatpak", "Flatpak"), ("bazzite", "Bazzite"),
            ("chimeraos", "ChimeraOS"), ("cachyos", "CachyOS"),
            ("arch", "Arch"), ("kde", "KDE"), ("fcitx", "Fcitx"),
            ("moonlight", "Moonlight"), ("munlait", "Moonlight"),
            ("sunshine", "Sunshine"), ("chiaki", "Chiaki"),
            ("emudeck", "EmuDeck"), ("retroarch", "RetroArch"),
            ("lossless", "Lossless"), ("optiscaler", "OptiScaler"),
            ("balatro", "Balatro"), ("silksong", "Silksong"),
            ("brotato", "Brotato"), ("hades", "Hades"), ("celeste", "Celeste"),
            ("cyberpunk", "Cyberpunk"), ("helldivers", "Helldivers"),
            ("palworld", "Palworld"), ("factorio", "Factorio"),
            ("terraria", "Terraria"), ("valheim", "Valheim"),
            ("rimworld", "RimWorld"), ("deadlock", "Deadlock"),
            ("satisfactory", "Satisfactory"), ("hogwarts", "Hogwarts"),
            ("elden", "Elden"), ("sekiro", "Sekiro"),
            ("obs", "OBS"), ("ffmpeg", "FFmpeg"), ("pipewire", "PipeWire"),
            ("wayland", "Wayland"), ("xwayland", "Xwayland"),
            ("vulkan", "Vulkan"), ("mesa", "Mesa"),
            ("ibus", "IBus"), ("rime", "Rime"), ("rust", "Rust"), ("rast", "Rust"),
            ("rasd", "Rust"), ("python", "Python"), ("paison", "Python"),
            ("finder", "Finder"), ("findder", "Finder"), ("fainder", "Finder"),
            ("docker", "Docker"), ("git", "Git"), ("github", "GitHub"),
            ("openai", "OpenAI"), ("opena", "OpenAI"), ("elevenlabs", "ElevenLabs"),
            ("whisper", "Whisper"), ("wisper", "Whisper"), ("gemini", "Gemini"),
            ("claude", "Claude"), ("codex", "Codex"), ("notion", "Notion"),
            ("noshen", "Notion"), ("tailscale", "Tailscale"), ("zerotier", "ZeroTier"),
            ("gateway_compat", "OpenAI-Compat"), ("paraformer", "Paraformer"),
            ("qwen", "Qwen"), ("deepseek", "DeepSeek"),
            ("app", "App"), ("bug", "bug"), ("tab", "Tab"), ("key", "Key"),
            ("web", "Web"), ("pro", "Pro"), ("max", "Max"), ("mini", "Mini"),
            ("demo", "demo"), ("test", "test"), ("code", "code"), ("mode", "mode"),
            ("node", "node"), ("file", "file"), ("list", "list"), ("menu", "menu"),
            ("page", "page"), ("view", "view"), ("play", "play"), ("game", "game"),
        ];

        let mut exact = HashMap::with_capacity(exact_pairs.len() * 2);
        for &(k, v) in exact_pairs {
            exact.insert(k, v);
        }

        let phonetic_targets: Vec<(&str, &str)> = vec![
            ("iphone", "iPhone"), ("steamdeck", "Steam Deck"), ("steamos", "SteamOS"),
            ("decky", "Decky"), ("gamescope", "Gamescope"), ("mangohud", "MangoHud"),
            ("flatpak", "Flatpak"), ("bazzite", "Bazzite"), ("cachyos", "CachyOS"),
            ("moonlight", "Moonlight"), ("sunshine", "Sunshine"), ("chiaki", "Chiaki"),
            ("emudeck", "EmuDeck"), ("retroarch", "RetroArch"), ("lossless", "Lossless"),
            ("optiscaler", "OptiScaler"), ("proton", "Proton"), ("protondb", "ProtonDB"),
            ("balatro", "Balatro"), ("silksong", "Silksong"), ("brotato", "Brotato"),
            ("hades", "Hades"), ("celeste", "Celeste"), ("cyberpunk", "Cyberpunk"),
            ("helldivers", "Helldivers"), ("palworld", "Palworld"),
            ("factorio", "Factorio"), ("terraria", "Terraria"),
            ("valheim", "Valheim"), ("rimworld", "RimWorld"),
            ("deadlock", "Deadlock"), ("satisfactory", "Satisfactory"),
            ("hogwarts", "Hogwarts"), ("sekiro", "Sekiro"),
            ("openai", "OpenAI"), ("elevenlabs", "ElevenLabs"),
            ("whisper", "Whisper"), ("gemini", "Gemini"), ("deepseek", "DeepSeek"),
            ("claude", "Claude"), ("codex", "Codex"), ("notion", "Notion"),
            ("finder", "Finder"), ("docker", "Docker"), ("github", "GitHub"),
            ("python", "Python"), ("linux", "Linux"), ("macos", "macOS"),
            ("windows", "Windows"), ("android", "Android"), ("wayland", "Wayland"),
            ("vulkan", "Vulkan"), ("pipewire", "PipeWire"), ("tailscale", "Tailscale"),
            ("bluetooth", "Bluetooth"), ("keyboard", "Keyboard"), ("trackpad", "Trackpad"),
            ("controller", "Controller"), ("shader", "Shader"), ("plugin", "Plugin"),
            ("agent", "Agent"), ("model", "Model"), ("token", "Token"),
            ("cursor", "Cursor"), ("panel", "Panel"), ("layout", "Layout"),
            ("theme", "Theme"), ("switch", "Switch"), ("button", "Button"),
            ("slider", "Slider"), ("config", "Config"), ("server", "Server"),
            ("client", "Client"), ("stream", "Stream"), ("record", "Record"),
            ("update", "Update"), ("system", "System"), ("memory", "Memory"),
            ("thread", "Thread"), ("buffer", "Buffer"), ("screen", "Screen"),
            ("window", "Window"), ("search", "Search"), ("filter", "Filter"),
        ];

        EnLexMaps { exact, phonetic_targets }
    })
}

fn file_stamp(p: &Path) -> (u64, i64, i64) {
    match fs::metadata(p) {
        Ok(m) => (m.len(), m.mtime(), m.mtime_nsec()),
        Err(_) => (0, 0, 0),
    }
}

pub fn load_dynamic_en_overlay(data_dir: &Path) -> Option<Arc<DynamicEnOverlay>> {
    static CACHE: OnceLock<Mutex<Option<(String, Arc<DynamicEnOverlay>)>>> = OnceLock::new();
    let state_file = data_dir.join("state.json");
    let custom_phrase = data_dir.join("rime-user/custom_phrase.txt");
    let (st_sz, st_mt, st_ns) = file_stamp(&state_file);
    let (cp_sz, cp_mt, cp_ns) = file_stamp(&custom_phrase);

    let mut enabled_addons: Vec<String> = Vec::new();
    if st_sz > 0
        && let Ok(raw) = fs::read_to_string(&state_file)
        && let Ok(val) = serde_json::from_str::<Value>(&raw)
        && let Some(arr) = val.get("enabledAddons").and_then(Value::as_array)
    {
        for item in arr {
            if let Some(s) = item.as_str() {
                enabled_addons.push(s.to_string());
            }
        }
    }

    let mut sig = format!(
        "{}:{st_sz}:{st_mt}:{st_ns}|cp:{cp_sz}:{cp_mt}:{cp_ns}",
        data_dir.display()
    );
    let mut tsv_paths = Vec::new();
    for aid in &enabled_addons {
        let p = data_dir.join("repos").join(aid).join("en_terms.tsv");
        let (sz, mt, ns) = file_stamp(&p);
        if sz > 0 {
            sig.push_str(&format!("|{aid}:{sz}:{mt}:{ns}"));
            tsv_paths.push(p);
        }
    }

    if cp_sz == 0 && tsv_paths.is_empty() {
        return None;
    }

    let lock = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock()
        && let Some((cached_sig, arc)) = guard.as_ref()
        && cached_sig == &sig
    {
        return if arc.exact.is_empty() { None } else { Some(arc.clone()) };
    }

    let mut ov = DynamicEnOverlay::default();
    let mut insert_term = |key_raw: &str, canon_raw: &str| {
        let canon = canon_raw.trim();
        if canon.len() < 2 || canon.len() > 24 || ov.exact.len() >= 2048 {
            return;
        }
        let key: String = key_raw
            .chars()
            .filter(|c| c.is_ascii_alphabetic())
            .map(|c| c.to_ascii_lowercase())
            .collect();
        if key.len() < 2 || key.len() > 20 {
            return;
        }
        let is_new = !ov.exact.contains_key(&key);
        ov.exact.insert(key.clone(), canon.to_string());
        if is_new && key.len() >= 5 && ov.phonetic_targets.len() < 768 {
            ov.phonetic_targets.push((key, canon.to_string()));
        }
    };

    for tp in &tsv_paths {
        if let Ok(txt) = fs::read_to_string(tp) {
            for raw_ln in txt.lines() {
                let ln = raw_ln.trim();
                if ln.is_empty() || ln.starts_with('#') {
                    continue;
                }
                let mut cols = ln.split('\t');
                if let (Some(k), Some(v)) = (cols.next(), cols.next()) {
                    insert_term(k, v);
                }
            }
        }
    }

    // User custom_phrase.txt takes highest priority so custom ASCII brand/game terms win
    if cp_sz > 0
        && let Ok(txt) = fs::read_to_string(&custom_phrase)
    {
        for raw_ln in txt.lines() {
            let ln = raw_ln.trim();
            if ln.is_empty() || ln.starts_with('#') {
                continue;
            }
            let mut cols = ln.split('\t');
            if let Some(word) = cols.next() {
                let w = word.trim();
                if w.len() >= 2
                    && w.len() <= 20
                    && w.chars().all(|c| c.is_ascii_alphabetic() || c == '-' || c == ' ')
                    && w.chars().any(|c| c.is_ascii_alphabetic())
                {
                    insert_term(w, w);
                }
            }
        }
    }

    let arc = Arc::new(ov);
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((sig, arc.clone()));
    }
    if arc.exact.is_empty() { None } else { Some(arc) }
}

pub fn clear_dynamic_en_cache() {
    // Best-effort no-op footprint (<120 KiB max)
}

fn dedup_repeats(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev = '\0';
    let mut run = 0usize;
    for ch in s.chars() {
        if ch == prev {
            run += 1;
            if run < 2 {
                out.push(ch);
            }
        } else {
            prev = ch;
            run = 0;
            out.push(ch);
        }
    }
    out
}

fn phonetic_sub_cost(a: u8, b: u8) -> f32 {
    if a == b {
        return 0.0;
    }
    let (x, y) = if a < b { (a, b) } else { (b, a) };
    let near_vowels = matches!(
        (x, y),
        (b'a', b'e') | (b'e', b'i') | (b'a', b'i') | (b'o', b'u') | (b'a', b'u')
    );
    if near_vowels {
        return 0.42;
    }
    let near_consonants = matches!(
        (x, y),
        (b'b', b'p')
            | (b'd', b't')
            | (b'g', b'k')
            | (b'c', b'k')
            | (b'c', b's')
            | (b's', b'z')
            | (b'f', b'v')
            | (b'l', b'r')
            | (b'm', b'n')
    );
    if near_consonants {
        return 0.45;
    }
    1.0
}

fn phonetic_distance(query: &str, target: &str) -> f32 {
    let q = query.as_bytes();
    let t = target.as_bytes();
    let m = q.len();
    let n = t.len();
    if m.abs_diff(n) > 2 {
        return 99.0;
    }
    let mut prev = vec![0.0f32; n + 1];
    let mut curr = vec![0.0f32; n + 1];
    for j in 1..=n {
        prev[j] = prev[j - 1] + if j == n && t[j - 1] == b'e' { 0.35 } else { 0.85 };
    }
    for i in 1..=m {
        curr[0] = prev[0] + 0.85;
        for j in 1..=n {
            let sub = prev[j - 1] + phonetic_sub_cost(q[i - 1], t[j - 1]);
            let del = prev[j] + if i > 1 && q[i - 1] == q[i - 2] { 0.3 } else { 0.85 };
            let ins_cost = if j == n && t[j - 1] == b'e' {
                0.35
            } else if j > 1 && t[j - 1] == t[j - 2] {
                0.35
            } else {
                0.85
            };
            let ins = curr[j - 1] + ins_cost;
            curr[j] = sub.min(del).min(ins);
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    prev[n]
}

fn resolve_letter_run(
    collapsed: &str,
    was_multi_single_letters: bool,
    dyn_ov: Option<&DynamicEnOverlay>,
) -> String {
    if let Some(ov) = dyn_ov
        && let Some(hit) = ov.exact.get(collapsed)
    {
        return hit.clone();
    }
    let maps = en_maps();
    if let Some(&hit) = maps.exact.get(collapsed) {
        return hit.to_string();
    }
    let dedup = dedup_repeats(collapsed);
    if let Some(ov) = dyn_ov
        && let Some(hit) = ov.exact.get(dedup.as_str())
    {
        return hit.clone();
    }
    if let Some(&hit) = maps.exact.get(dedup.as_str()) {
        return hit.to_string();
    }

    if collapsed.len() >= 4 {
        let mut best_owned: Option<(String, f32)> = None;
        let mut second_d = 99.0f32;
        for &(cand_key, canonical) in &maps.phonetic_targets {
            let d = phonetic_distance(collapsed, cand_key).min(phonetic_distance(&dedup, cand_key));
            if let Some((ref b_canon, b_d)) = best_owned {
                if d < b_d {
                    if b_canon != canonical {
                        second_d = b_d;
                    }
                    best_owned = Some((canonical.to_string(), d));
                } else if b_canon != canonical && d < second_d {
                    second_d = d;
                }
            } else {
                best_owned = Some((canonical.to_string(), d));
            }
        }
        if let Some(ov) = dyn_ov {
            for (cand_key, canonical) in &ov.phonetic_targets {
                let d = phonetic_distance(collapsed, cand_key).min(phonetic_distance(&dedup, cand_key));
                if let Some((ref b_canon, b_d)) = best_owned {
                    if d < b_d {
                        if b_canon != canonical {
                            second_d = b_d;
                        }
                        best_owned = Some((canonical.clone(), d));
                    } else if b_canon != canonical && d < second_d {
                        second_d = d;
                    }
                } else {
                    best_owned = Some((canonical.clone(), d));
                }
            }
        }
        let max_d = if collapsed.len() <= 5 { 0.92 } else { 1.38 };
        if let Some((canon, d)) = best_owned {
            if d <= max_d && (second_d - d >= 0.25 || d <= 0.46) {
                return canon;
            }
        }
    }

    if was_multi_single_letters && (2..=4).contains(&collapsed.len()) {
        return collapsed.to_ascii_uppercase();
    }
    collapsed.to_string()
}

fn trailing_number_suffix(prefix_lower: &str, next_ch: char) -> Option<char> {
    if matches!(prefix_lower, "fsr" | "dlss") {
        return match next_ch {
            '二' | '2' => Some('2'),
            '三' | '3' => Some('3'),
            '四' | '4' => Some('4'),
            _ => None,
        };
    }
    let allow = matches!(prefix_lower, "ipv" | "mp" | "gpt" | "ddr" | "usb" | "ps");
    if !allow {
        return None;
    }
    match next_ch {
        '三' | '3' => Some('3'),
        '四' | '4' => Some('4'),
        '五' | '5' => Some('5'),
        '六' | '6' => Some('6'),
        _ => None,
    }
}

pub fn restore_paraformer_english(input: &str) -> String {
    restore_paraformer_english_with_overlay(input, None)
}

pub fn restore_paraformer_english_with_data_dir(input: &str, data_dir: Option<&Path>) -> String {
    if !input.bytes().any(|b| b.is_ascii_alphabetic()) {
        return input.to_string();
    }
    let ov = data_dir.and_then(load_dynamic_en_overlay);
    restore_paraformer_english_with_overlay(input, ov.as_deref())
}

pub fn restore_paraformer_english_with_overlay(
    input: &str,
    dyn_ov: Option<&DynamicEnOverlay>,
) -> String {
    if !input.bytes().any(|b| b.is_ascii_alphabetic()) {
        return input.to_string();
    }
    let chars: Vec<(usize, char)> = input.char_indices().collect();
    let n = chars.len();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;

    while i < n {
        let (_, ch) = chars[i];
        if !ch.is_ascii_alphabetic() {
            if ch == ' ' && i > 0 && i + 1 < n {
                let prev_c = chars[i - 1].1;
                let next_c = chars[i + 1].1;
                if !prev_c.is_ascii() && !next_c.is_ascii() {
                    i += 1;
                    continue;
                }
            }
            out.push(ch);
            i += 1;
            continue;
        }

        let mut tokens: Vec<String> = Vec::new();
        let mut j = i;
        loop {
            let mut tok = String::new();
            while j < n && chars[j].1.is_ascii_alphabetic() {
                tok.push(chars[j].1.to_ascii_lowercase());
                j += 1;
            }
            if tok.is_empty() {
                break;
            }
            tokens.push(tok);

            let saved_j = j;
            let mut ws_count = 0usize;
            while j < n && chars[j].1 == ' ' {
                ws_count += 1;
                j += 1;
            }
            if ws_count > 0 && j < n && chars[j].1.is_ascii_alphabetic() {
                let mut k = j;
                while k < n && chars[k].1.is_ascii_alphabetic() {
                    k += 1;
                }
                let next_len = k - j;
                let cur_all_short = tokens.iter().all(|t| t.len() <= 2);
                if cur_all_short && next_len <= 2 {
                    continue;
                }
            }
            j = saved_j;
            break;
        }

        let was_multi_single = tokens.len() >= 2 && tokens.iter().all(|t| t.len() <= 2);
        let mut collapsed = tokens.concat();

        if j < n {
            let mut k = j;
            while k < n && chars[k].1 == ' ' {
                k += 1;
            }
            if k < n {
                if let Some(digit) = trailing_number_suffix(&collapsed, chars[k].1) {
                    collapsed.push(digit);
                    j = k + 1;
                }
            }
        }

        let resolved = if was_multi_single || tokens.len() == 1 {
            resolve_letter_run(&collapsed, was_multi_single, dyn_ov)
        } else {
            tokens.join(" ")
        };

        if out.ends_with(' ') {
            let before_sp = out[..out.len() - 1].chars().next_back();
            if before_sp.is_some_and(|c| !c.is_ascii()) {
                out.pop();
            }
        }
        out.push_str(&resolved);

        if j < n && chars[j].1 == ' ' && j + 1 < n && !chars[j + 1].1.is_ascii() {
            j += 1;
        }
        i = j;
    }

    out
}
