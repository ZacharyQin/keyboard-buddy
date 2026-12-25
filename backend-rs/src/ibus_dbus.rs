use crate::engine_state::UiAction;
use crate::paths::KBPaths;
use dbus::Message;
use dbus::arg::messageitem::{MessageItem, MessageItemArray};
use dbus::channel::{BusType, Channel};
use dbus::strings::{Interface, Member, Path as DbusPath, Signature};
use std::fs;
use std::path::Path;

pub const IBUS_SERVICE_NAME: &str = "org.freedesktop.IBus.KeyboardBuddy";
pub const IBUS_FACTORY_PATH: &str = "/org/freedesktop/IBus/Factory";
pub const IBUS_FACTORY_IFACE: &str = "org.freedesktop.IBus.Factory";
pub const IBUS_ENGINE_IFACE: &str = "org.freedesktop.IBus.Engine";
pub const IBUS_SERVICE_IFACE: &str = "org.freedesktop.IBus.Service";
pub const IBUS_CONFIG_IFACE: &str = "org.freedesktop.IBus.Config";

pub const FACTORY_INTROSPECT_XML: &str = r#"<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">
<node>
  <interface name="org.freedesktop.IBus.Service">
    <method name="Destroy"/>
  </interface>
  <interface name="org.freedesktop.IBus.Factory">
    <method name="CreateEngine">
      <arg direction="in" type="s" name="name"/>
      <arg direction="out" type="o" name="engine"/>
    </method>
  </interface>
</node>
"#;

pub const ENGINE_INTROSPECT_XML: &str = r#"<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">
<node>
  <interface name="org.freedesktop.IBus.Service">
    <method name="Destroy"/>
  </interface>
  <interface name="org.freedesktop.IBus.Engine">
    <method name="ProcessKeyEvent">
      <arg direction="in" type="u" name="keyval"/>
      <arg direction="in" type="u" name="keycode"/>
      <arg direction="in" type="u" name="state"/>
      <arg direction="out" type="b" name="handled"/>
    </method>
    <method name="SetCursorLocation">
      <arg direction="in" type="i" name="x"/>
      <arg direction="in" type="i" name="y"/>
      <arg direction="in" type="i" name="w"/>
      <arg direction="in" type="h" name="h"/>
    </method>
    <method name="ProcessHandWritingEvent">
      <arg direction="in" type="ad" name="coordinates"/>
    </method>
    <method name="CancelHandWriting">
      <arg direction="in" type="u" name="n_strokes"/>
    </method>
    <method name="SetCapabilities">
      <arg direction="in" type="u" name="caps"/>
    </method>
    <method name="PropertyActivate">
      <arg direction="in" type="s" name="name"/>
      <arg direction="in" type="u" name="state"/>
    </method>
    <method name="PropertyShow">
      <arg direction="in" type="s" name="name"/>
    </method>
    <method name="PropertyHide">
      <arg direction="in" type="s" name="name"/>
    </method>
    <method name="CandidateClicked">
      <arg direction="in" type="u" name="index"/>
      <arg direction="in" type="u" name="button"/>
      <arg direction="in" type="u" name="state"/>
    </method>
    <method name="FocusIn"/>
    <method name="FocusInId">
      <arg direction="in" type="s" name="object_path"/>
      <arg direction="in" type="s" name="client"/>
    </method>
    <method name="FocusOut"/>
    <method name="FocusOutId">
      <arg direction="in" type="s" name="object_path"/>
    </method>
    <method name="Reset"/>
    <method name="Enable"/>
    <method name="Disable"/>
    <method name="PageUp"/>
    <method name="PageDown"/>
    <method name="CursorUp"/>
    <method name="CursorDown"/>
    <method name="SetSurroundingText">
      <arg direction="in" type="v" name="text"/>
      <arg direction="in" type="u" name="cursor_pos"/>
      <arg direction="in" type="u" name="anchor_pos"/>
    </method>
    <signal name="CommitText"><arg type="v" name="text"/></signal>
    <signal name="UpdatePreeditText">
      <arg type="v" name="text"/><arg type="u" name="cursor_pos"/><arg type="b" name="visible"/><arg type="u" name="mode"/>
    </signal>
    <signal name="HidePreeditText"/>
    <signal name="UpdateAuxiliaryText"><arg type="v" name="text"/><arg type="b" name="visible"/></signal>
    <signal name="HideAuxiliaryText"/>
    <signal name="UpdateLookupTable"><arg type="v" name="table"/><arg type="b" name="visible"/></signal>
    <signal name="HideLookupTable"/>
    <signal name="RegisterProperties"><arg type="v" name="props"/></signal>
    <signal name="UpdateProperty"><arg type="v" name="prop"/></signal>
    <property name="ContentType" type="(uu)" access="write"/>
    <property name="FocusId" type="(b)" access="read"/>
    <property name="ActiveSurroundingText" type="(b)" access="read"/>
  </interface>
</node>
"#;

pub fn resolve_ibus_address(paths: &KBPaths) -> Option<String> {
    if let Ok(addr) = std::env::var("IBUS_ADDRESS")
        && !addr.trim().is_empty()
    {
        return Some(addr.trim().to_string());
    }
    let bus_dir = std::env::var_os("XDG_CONFIG_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| paths.home.join(".config"))
        .join("ibus/bus");
    let rd = fs::read_dir(&bus_dir).ok()?;

    let display_hint = std::env::var("DISPLAY")
        .ok()
        .and_then(|d| d.split(':').nth(1).and_then(|s| s.split('.').next()).map(|s| format!("unix-{s}")));
    let wayland_hint = std::env::var("WAYLAND_DISPLAY")
        .ok()
        .filter(|s| !s.is_empty())
        .map(|w| format!("unix-{w}"));

    let mut candidates: Vec<(i32, i64, String)> = Vec::new();
    for ent in rd.flatten() {
        let fname = ent.file_name().to_string_lossy().into_owned();
        let Ok(content) = fs::read_to_string(ent.path()) else { continue };
        let mut addr: Option<String> = None;
        let mut pid: Option<i32> = None;
        for line in content.lines() {
            let s = line.trim();
            if let Some(rest) = s.strip_prefix("IBUS_ADDRESS=") {
                addr = Some(rest.trim().to_string());
            } else if let Some(rest) = s.strip_prefix("IBUS_DAEMON_PID=") {
                pid = rest.trim().parse::<i32>().ok();
            }
        }
        let Some(addr_str) = addr.filter(|a| !a.is_empty()) else { continue };
        if let Some(p) = pid
            && p > 0
            && unsafe { libc::kill(p, 0) } != 0
        {
            continue;
        }
        // Check socket file exists if unix:path=...
        if let Some(sock_part) = addr_str.strip_prefix("unix:path=") {
            let sock_file = sock_part.split(',').next().unwrap_or("");
            if !sock_file.is_empty() && !Path::new(sock_file).exists() {
                continue;
            }
        }
        let mut score = 0;
        if let Some(ref dh) = display_hint
            && fname.ends_with(dh)
        {
            score += 10;
        }
        if let Some(ref wh) = wayland_hint
            && fname.ends_with(wh)
        {
            score += 5;
        }
        let mtime = ent
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        candidates.push((score, mtime, addr_str));
    }

    candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    candidates.into_iter().next().map(|x| x.2)
}

fn empty_attachments_dict() -> MessageItem {
    MessageItem::Array(
        MessageItemArray::new(Vec::new(), Signature::from("a{sv}")).expect("valid a{sv} signature"),
    )
}

fn empty_variant_array() -> MessageItem {
    MessageItem::Array(
        MessageItemArray::new(Vec::new(), Signature::from("av")).expect("valid av signature"),
    )
}

pub fn ibus_attr_list_variant() -> MessageItem {
    MessageItem::Variant(Box::new(MessageItem::Struct(vec![
        MessageItem::Str("IBusAttrList".into()),
        empty_attachments_dict(),
        empty_variant_array(),
    ])))
}

pub fn ibus_text_variant(text: &str) -> MessageItem {
    MessageItem::Variant(Box::new(MessageItem::Struct(vec![
        MessageItem::Str("IBusText".into()),
        empty_attachments_dict(),
        MessageItem::Str(text.into()),
        ibus_attr_list_variant(),
    ])))
}

pub fn ibus_lookup_table_variant(
    page_size: u32,
    cursor_pos: u32,
    cursor_visible: bool,
    round: bool,
    orientation: i32,
    entries: &[String],
) -> MessageItem {
    let cand_items: Vec<MessageItem> = entries.iter().map(|s| ibus_text_variant(s)).collect();
    let cand_arr = MessageItem::Array(
        MessageItemArray::new(cand_items, Signature::from("av")).expect("valid av candidates"),
    );
    MessageItem::Variant(Box::new(MessageItem::Struct(vec![
        MessageItem::Str("IBusLookupTable".into()),
        empty_attachments_dict(),
        MessageItem::UInt32(page_size),
        MessageItem::UInt32(cursor_pos),
        MessageItem::Bool(cursor_visible),
        MessageItem::Bool(round),
        MessageItem::Int32(orientation),
        cand_arr,
        empty_variant_array(),
    ])))
}

pub fn empty_ibus_prop_list_variant() -> MessageItem {
    MessageItem::Variant(Box::new(MessageItem::Struct(vec![
        MessageItem::Str("IBusPropList".into()),
        empty_attachments_dict(),
        empty_variant_array(),
    ])))
}

pub fn ibus_simp_property_variant(simplified: bool) -> MessageItem {
    let lbl = if simplified { "简" } else { "繁" };
    MessageItem::Variant(Box::new(MessageItem::Struct(vec![
        MessageItem::Str("IBusProperty".into()),
        empty_attachments_dict(),
        MessageItem::Str("mode.simp".into()),
        MessageItem::UInt32(0), // PROP_TYPE_NORMAL
        ibus_text_variant(lbl),
        MessageItem::Str(String::new()),
        ibus_text_variant("简繁切换"),
        MessageItem::Bool(true),
        MessageItem::Bool(true),
        MessageItem::UInt32(0), // PROP_STATE_UNCHECKED
        empty_ibus_prop_list_variant(),
        ibus_text_variant(""),
    ])))
}

pub fn ibus_prop_list_variant(has_simp_toggle: bool, simplified: bool) -> MessageItem {
    if !has_simp_toggle {
        return empty_ibus_prop_list_variant();
    }
    let props_arr = MessageItem::Array(
        MessageItemArray::new(vec![ibus_simp_property_variant(simplified)], Signature::from("av"))
            .expect("valid av props"),
    );
    MessageItem::Variant(Box::new(MessageItem::Struct(vec![
        MessageItem::Str("IBusPropList".into()),
        empty_attachments_dict(),
        props_arr,
    ])))
}

pub fn build_ui_signal(engine_path: &str, action: &UiAction) -> Option<Message> {
    let p = DbusPath::from(engine_path);
    let iface = Interface::from(IBUS_ENGINE_IFACE);
    match action {
        UiAction::HidePreedit => Some(Message::signal(&p, &iface, &Member::from("HidePreeditText"))),
        UiAction::HideAuxiliary => Some(Message::signal(&p, &iface, &Member::from("HideAuxiliaryText"))),
        UiAction::HideLookupTable => Some(Message::signal(&p, &iface, &Member::from("HideLookupTable"))),
        UiAction::UpdateAuxiliary(txt, vis) => {
            let mut m = Message::signal(&p, &iface, &Member::from("UpdateAuxiliaryText"));
            m.append_items(&[ibus_text_variant(txt), MessageItem::Bool(*vis)]);
            Some(m)
        }
        UiAction::UpdateLookupTable {
            page_size,
            cursor_pos,
            entries,
            visible,
        } => {
            let mut m = Message::signal(&p, &iface, &Member::from("UpdateLookupTable"));
            let tbl = ibus_lookup_table_variant(*page_size, *cursor_pos, true, false, 0, entries);
            m.append_items(&[tbl, MessageItem::Bool(*visible)]);
            Some(m)
        }
        UiAction::CommitText(txt) => {
            let mut m = Message::signal(&p, &iface, &Member::from("CommitText"));
            m.append_items(&[ibus_text_variant(txt)]);
            Some(m)
        }
        UiAction::RegisterProperties {
            has_simp_toggle,
            simplified,
        } => {
            let mut m = Message::signal(&p, &iface, &Member::from("RegisterProperties"));
            m.append_items(&[ibus_prop_list_variant(*has_simp_toggle, *simplified)]);
            Some(m)
        }
        UiAction::UpdateSimpProperty { simplified } => {
            let mut m = Message::signal(&p, &iface, &Member::from("UpdateProperty"));
            m.append_items(&[ibus_simp_property_variant(*simplified)]);
            Some(m)
        }
    }
}

pub fn connect_ibus_channel(address: &str, claim_bus_name: bool) -> Result<Channel, String> {
    let mut chan = Channel::open_private(address).map_err(|e| format!("open_private failed: {e}"))?;
    chan.register().map_err(|e| format!("D-Bus Hello register failed: {e}"))?;

    // Subscribe to org.freedesktop.IBus.Config ValueChanged signal
    let mut add_match = Message::new_method_call(
        "org.freedesktop.DBus",
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
        "AddMatch",
    )?;
    add_match.append_items(&[MessageItem::Str(
        "type='signal',interface='org.freedesktop.IBus.Config',member='ValueChanged'".into(),
    )]);
    let _ = chan.send_with_reply_and_block(add_match, std::time::Duration::from_millis(800));

    if claim_bus_name {
        let mut req = Message::new_method_call(
            "org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
            "RequestName",
        )?;
        // DBUS_NAME_FLAG_REPLACE_EXISTING (0x2) | DBUS_NAME_FLAG_ALLOW_REPLACEMENT (0x1) | DO_NOT_QUEUE (0x4) = 7
        req.append_items(&[
            MessageItem::Str(IBUS_SERVICE_NAME.into()),
            MessageItem::UInt32(0x1 | 0x2),
        ]);
        let reply = chan
            .send_with_reply_and_block(req, std::time::Duration::from_secs(2))
            .map_err(|e| format!("RequestName failed: {e}"))?;
        let code: u32 = reply.read1().unwrap_or(0);
        if code != 1 && code != 4 {
            return Err(format!("RequestName({IBUS_SERVICE_NAME}) returned unexpected code {code}"));
        }
    }

    chan.set_watch_enabled(true);
    let _ = BusType::Session; // suppress unused warning if any
    Ok(chan)
}

pub fn extract_content_type_tuple(item: &MessageItem) -> Option<(u32, u32)> {
    match item {
        MessageItem::Variant(inner) => extract_content_type_tuple(inner),
        MessageItem::Struct(fields) if fields.len() >= 2 => {
            let p = match &fields[0] {
                MessageItem::UInt32(v) => *v,
                MessageItem::Int32(v) => *v as u32,
                _ => return None,
            };
            let h = match &fields[1] {
                MessageItem::UInt32(v) => *v,
                MessageItem::Int32(v) => *v as u32,
                _ => return None,
            };
            Some((p, h))
        }
        _ => None,
    }
}
