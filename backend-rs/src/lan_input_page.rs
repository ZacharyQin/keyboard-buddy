pub fn render_pin_gate_html(locale: &str) -> String {
    let is_en = locale == "en";
    let title = if is_en { "Keyboard Buddy · PIN Pairing" } else { "Keyboard Buddy · PIN 配对" };
    let sub = if is_en { "Enter 4-digit PIN shown on Steam Deck" } else { "输入 Steam Deck 面板上的 4 位数字码" };
    let btn = if is_en { "Connect" } else { "连接" };
    let locked_msg = if is_en { "Locked after 5 wrong attempts. Re-open on Steam Deck." } else { "连续输错 5 次已锁定，请在 Steam Deck 重新开启。" };
    let wrong_msg = if is_en { "Invalid PIN · remaining: " } else { "PIN 错误 · 剩余次数：" };

    format!(
        r##"<!DOCTYPE html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>{title}</title>
<style>
*{{box-sizing:border-box;-webkit-tap-highlight-color:transparent}}
body{{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;background:#0b1018;color:#e8eef7;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:16px}}
.card{{width:100%;max-width:340px;background:#131a25;border:1px solid rgba(123,220,197,.26);border-radius:16px;padding:22px 20px;display:flex;flex-direction:column;gap:14px;box-shadow:0 16px 40px rgba(0,0,0,.48)}}
.hdr{{display:flex;align-items:center;gap:10px;font-weight:700;font-size:16px}}
.dot{{width:10px;height:10px;border-radius:50%;background:#7bdcc5;box-shadow:0 0 10px #7bdcc5}}
.sub{{font-size:12.5px;color:#8fa1b8}}
.pin-in{{width:100%;height:52px;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:#0a0f16;color:#62d9f5;font-size:26px;font-weight:700;letter-spacing:10px;text-align:center;outline:none;font-variant-numeric:tabular-nums}}
.pin-in:focus{{border-color:#62d9f5;box-shadow:0 0 0 2px rgba(98,217,245,.18)}}
.btn{{height:44px;border-radius:12px;border:none;background:linear-gradient(135deg,#2bb3d6,#1c86b8);color:#fff;font-size:15px;font-weight:700;cursor:pointer}}
.btn:disabled{{opacity:.45;cursor:not-allowed}}
.msg{{min-height:18px;font-size:12px;color:#ff6b7a;text-align:center}}
</style>
</head>
<body>
<form class="card" id="pinForm">
  <div class="hdr"><span class="dot"></span><span>{title}</span></div>
  <div class="sub">{sub}</div>
  <input id="pinInput" class="pin-in" type="text" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="••••" autofocus>
  <button id="pinBtn" class="btn" type="submit">{btn}</button>
  <div id="pinMsg" class="msg"></div>
</form>
<script>
(()=>{{
  try{{
    const saved=localStorage.getItem("kb_lan_bookmark_path");
    if(saved&&saved.charAt(0)==="/"&&saved.length>10){{
      fetch(saved+"/config",{{cache:"no-store"}}).then(r=>{{
        if(r.ok)location.replace(saved);
        else localStorage.removeItem("kb_lan_bookmark_path");
      }}).catch(()=>{{}});
    }}
  }}catch(_e){{}}
  const form=document.getElementById("pinForm");
  const inp=document.getElementById("pinInput");
  const btn=document.getElementById("pinBtn");
  const msg=document.getElementById("pinMsg");
  async function submitPin(){{
    const pin=(inp.value||"").replace(/\D/g,"").slice(0,4);
    if(pin.length!==4)return;
    btn.disabled=true;
    msg.textContent="";
    try{{
      const r=await fetch("/pair",{{method:"POST",headers:{{"Content-Type":"application/json"}},body:JSON.stringify({{pin}})}});
      const d=await r.json().catch(()=>({{}}));
      if(r.ok&&d.ok&&d.redirect){{
        inp.blur();
        location.replace(d.redirect);
        return;
      }}
      if(r.status===423||d.locked){{
        msg.textContent={locked_msg:?};
        inp.disabled=true;
        return;
      }}
      msg.textContent={wrong_msg:?}+String(d.remainingAttempts??0);
      inp.select();
    }}catch(_e){{
      msg.textContent="Network error";
    }}
    btn.disabled=false;
  }}
  inp.addEventListener("input",()=>{{
    inp.value=inp.value.replace(/\D/g,"").slice(0,4);
    if(inp.value.length===4)submitPin();
  }});
  form.addEventListener("submit",(e)=>{{e.preventDefault();submitPin();}});
}})();
</script>
</body>
</html>"##,
        lang = if is_en { "en" } else { "zh-CN" },
        title = title,
        sub = sub,
        btn = btn,
        locked_msg = locked_msg,
        wrong_msg = wrong_msg,
    )
}

pub fn render_companion_html(token: &str, locale: &str) -> String {
    let is_en = locale == "en";
    let lang = if is_en { "en" } else { "zh-CN" };
    let page_title = if is_en { "Steam Deck Companion Input" } else { "Steam Deck 协同输入" };
    let title = if is_en { "Deck Input" } else { "协同输入" };
    let live_lbl = if is_en { "Live" } else { "实时" };
    let draft_lbl = if is_en { "Draft" } else { "草稿" };
    let ph_live = if is_en { "Type, Rime or dictate -> live sync..." } else { "直接输入 / Rime 选词 / 触笔 -> 实时上屏..." };
    let ph_draft = if is_en { "Compose draft -> Enter / Push..." } else { "编辑草稿 -> 回车或点击推送..." };
    let push_lbl = if is_en { "Push" } else { "推送" };
    let guard_txt = if is_en { "Unpushed draft:" } else { "草稿未发送：" };
    let guard_push = if is_en { "Push & Live" } else { "推送并切换" };
    let guard_clear = if is_en { "Clear" } else { "清空切换" };
    let guard_cancel = if is_en { "Stay" } else { "保留" };
    let pad_hint = if is_en { "2D Scrub · Slide H / V" } else { "触控板 · 横滑光标 / 竖滑焦点" };
    let pc_pad_lbl = if is_en { "Touch Controls" } else { "虚拟触控盘" };
    let pc_hint_lbl = if is_en { "Empty box: Arrow/Backspace control Deck · Typing: local IME & selection" } else { "空框时方向键/退格直控掌机 · 输入时正常选词编辑" };
    let submit_lbl = if is_en { "Enter" } else { "回车" };
    let tuner_title = if is_en { "Keyboard Buddy" } else { "键盘与功能" };
    let back_lbl = if is_en { "Input" } else { "返回输入" };
    let stage_hint = if is_en { "Drag top bar to move · ⤡ corners to resize" } else { "拖顶栏移位 · 点 ⤡ 拖双下角调宽高" };
    let p_phone = if is_en { "Compact" } else { "紧凑悬浮" };
    let p_bal = if is_en { "Balanced" } else { "均衡悬浮" };
    let p_dock = if is_en { "Docked" } else { "原生停靠" };
    let need_lex_lbl = if is_en { "Need Lexicon" } else { "需开词库" };
    let need_voice_lbl = if is_en { "Need ASR" } else { "需配语音" };
    let t_native = if is_en { "Native" } else { "原生暗色" };
    let t_slate = if is_en { "Slate Glass" } else { "毛玻璃" };
    let t_custom = if is_en { "Custom" } else { "自定义" };
    let f_float = if is_en { "Floating Keyboard" } else { "悬浮键盘" };
    let f_cursor = if is_en { "Spacebar Cursor" } else { "空格光标" };
    let f_swipe = if is_en { "Glide Typing" } else { "滑行输入" };
    let f_voice = if is_en { "Voice Input" } else { "语音输入" };

    let mut out = format!(
        r##"<!DOCTYPE html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<title>{page_title}</title>
<style>
:root{{--kb-bg:#0b1018;--kb-card:#131b26;--kb-card2:#172130;--kb-line:rgba(255,255,255,.09);--kb-cyan:#62d9f5;--kb-mint:#7bdcc5;--kb-txt:#eaf1fa;--kb-sub:#8c9eb6}}
*{{box-sizing:border-box;-webkit-tap-highlight-color:transparent}}
body{{margin:0;min-height:100dvh;background:var(--kb-bg);color:var(--kb-txt);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;display:flex;justify-content:center;padding:10px 12px env(safe-area-inset-bottom,14px)}}
.app{{width:100%;max-width:480px;display:flex;flex-direction:column;gap:10px}}
.topbar,.seg,.icon-btn,.kbtn,.pad2d,.kb-stage-box,.kb-iconic-card,.kb-trow{{-webkit-user-select:none;user-select:none}}
.topbar{{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 2px}}
.brand{{display:flex;align-items:center;gap:7px;font-weight:700;font-size:14px}}
.dot{{width:8px;height:8px;border-radius:50%;background:var(--kb-mint);box-shadow:0 0 8px var(--kb-mint);transition:background .2s}}
.dot.err{{background:#ff5c70;box-shadow:0 0 8px #ff5c70}}
.seg{{display:inline-flex;background:#0f1621;border:1px solid var(--kb-line);border-radius:10px;padding:2px;gap:2px}}
.seg button{{border:none;background:transparent;color:var(--kb-sub);font-size:12px;font-weight:600;padding:5px 10px;border-radius:8px;cursor:pointer;display:flex;align-items:center;gap:4px}}
.seg button.on{{background:linear-gradient(135deg,rgba(123,220,197,.2),rgba(98,217,245,.14));color:var(--kb-mint)}}
.icon-btn{{width:34px;height:34px;border-radius:10px;border:1px solid var(--kb-line);background:var(--kb-card);color:var(--kb-txt);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0}}
.icon-btn.on{{border-color:rgba(123,220,197,.48);color:var(--kb-mint);background:linear-gradient(135deg,rgba(123,220,197,.2),rgba(98,217,245,.12))}}
.icon-btn svg{{width:17px;height:17px;stroke:currentColor;fill:none;stroke-width:1.85;stroke-linecap:round;stroke-linejoin:round}}
.capsule{{display:flex;align-items:center;gap:6px;background:var(--kb-card);border:1.5px solid rgba(98,217,245,.28);border-radius:14px;padding:4px 6px 4px 12px;min-height:46px;transition:border-color .15s;-webkit-user-select:text;user-select:text}}
.capsule:focus-within{{border-color:var(--kb-cyan);box-shadow:0 0 0 3px rgba(98,217,245,.14)}}
#inputBox{{flex:1;min-width:0;height:36px;border:none;outline:none;background:transparent;color:var(--kb-txt);font-size:16px;-webkit-user-select:text;user-select:text}}
#inputBox.is-masked{{-webkit-text-security:disc}}
#inputBox::placeholder{{color:#5f7087;font-size:13px}}
.push-btn{{height:34px;padding:0 12px;border-radius:10px;border:none;background:linear-gradient(135deg,#2bb3d6,#1a82b5);color:#fff;font-weight:700;font-size:13px;cursor:pointer;display:none;align-items:center;gap:4px;white-space:nowrap}}
.push-btn.show{{display:inline-flex}}
.guard{{display:none;align-items:center;justify-content:space-between;gap:6px;background:rgba(245,176,66,.13);border:1px solid rgba(245,176,66,.4);border-radius:12px;padding:7px 10px;font-size:12px}}
.guard.show{{display:flex}}
.guard-acts{{display:flex;gap:5px}}
.guard-acts button{{border:1px solid var(--kb-line);background:#182130;color:var(--kb-txt);border-radius:8px;padding:4px 8px;font-size:11.5px;font-weight:600;cursor:pointer}}
.guard-acts button.pri{{background:#2bb3d6;border-color:#2bb3d6;color:#fff}}
.pc-toggle-bar{{display:none;justify-content:space-between;align-items:center;gap:8px;font-size:11.5px;color:var(--kb-sub);padding:0 2px}}
.pc-toggle-btn{{border:1px solid var(--kb-line);background:var(--kb-card);color:var(--kb-sub);border-radius:8px;padding:4px 9px;font-size:11.5px;cursor:pointer;white-space:nowrap}}
.pc-toggle-btn.on{{color:var(--kb-cyan);border-color:rgba(98,217,245,.4)}}
.deck{{display:flex;flex-direction:column;gap:8px}}
.act-row{{display:grid;grid-template-columns:1fr 1fr 1.35fr 1.35fr;gap:7px}}
.kbtn{{height:44px;border-radius:12px;border:1px solid var(--kb-line);background:var(--kb-card);color:var(--kb-txt);font-size:13.5px;font-weight:600;display:flex;align-items:center;justify-content:center;gap:5px;cursor:pointer;touch-action:manipulation}}
.kbtn:active,.kbtn.act{{background:rgba(98,217,245,.2);border-color:var(--kb-cyan);transform:scale(.98)}}
.kbtn.bs{{color:#ff9aa6;border-color:rgba(255,120,138,.24)}}
.kbtn.ent{{background:linear-gradient(135deg,rgba(43,179,214,.28),rgba(26,130,181,.28));border-color:rgba(98,217,245,.4);color:var(--kb-cyan)}}
.pad2d{{position:relative;height:132px;border-radius:16px;background:radial-gradient(circle at 50% 50%,rgba(98,217,245,.10),rgba(19,27,38,.96) 72%);border:1px solid rgba(98,217,245,.24);display:flex;align-items:center;justify-content:center;touch-action:none;overflow:hidden}}
.pad2d-grid{{position:absolute;inset:0;background-image:linear-gradient(rgba(255,255,255,.04) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.04) 1px,transparent 1px);background-size:24px 24px;pointer-events:none}}
.pad2d-hint{{font-size:12px;color:var(--kb-sub);pointer-events:none;z-index:1}}
.puck{{position:absolute;width:30px;height:30px;border-radius:50%;background:rgba(98,217,245,.28);border:1.5px solid var(--kb-cyan);box-shadow:0 0 14px rgba(98,217,245,.55);transform:translate(-50%,-50%);left:50%;top:50%;opacity:0;transition:opacity .15s;pointer-events:none}}
.puck.on{{opacity:1}}
.inv-t{{display:none;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(2,46px);gap:7px}}
.inv-t.show{{display:grid}}
.pad2d.hide{{display:none}}
/* Layer 2: Authentic Steam Deck Stage + QAM Bento Card Stack */
.tuner{{display:none;flex-direction:column;gap:9px}}
.tuner.show{{display:flex}}
.view-in.hide{{display:none}}
.kb-card{{background:linear-gradient(180deg,rgba(22,31,44,.92),rgba(16,23,34,.95));border:1px solid var(--kb-line);border-radius:14px;padding:10px;display:flex;flex-direction:column;gap:8px;box-shadow:0 8px 24px rgba(0,0,0,.32)}}
.kb-card-hdr{{display:flex;align-items:center;justify-content:space-between;gap:8px}}
.kb-mono-tag{{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;font-weight:700;padding:2px 7px;border-radius:999px;color:var(--kb-mint);background:rgba(123,220,197,.13);border:1px solid rgba(123,220,197,.3);font-variant-numeric:tabular-nums}}
.kb-back-btn{{border:1px solid var(--kb-line);background:rgba(255,255,255,.04);color:var(--kb-txt);border-radius:9px;padding:5px 10px;font-size:12px;font-weight:600;cursor:pointer}}
.kb-stage-box{{position:relative;width:100%;aspect-ratio:16/10;border-radius:12px;background:radial-gradient(120% 90% at 50% 12%,#1b283a 0%,#0c121b 65%,#090d14 100%);border:1px solid rgba(255,255,255,.12);overflow:hidden;touch-action:none}}
.kb-stage-hud{{position:absolute;top:0;left:0;right:0;height:24px;background:rgba(8,12,18,.72);border-bottom:1px solid rgba(255,255,255,.07);display:flex;align-items:center;justify-content:space-between;padding:0 9px;font-size:10.5px;color:var(--kb-sub);z-index:2}}
.kb-stage-anchor{{position:absolute;width:16px;height:16px;border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:4}}
.kb-stage-anchor span{{width:6px;height:6px;border-radius:50%;background:rgba(255,255,255,.28);border:1px solid rgba(255,255,255,.45);transition:transform .14s,background .14s}}
.kb-stage-anchor.active span{{background:var(--kb-mint);border-color:#fff;transform:scale(1.35);box-shadow:0 0 8px var(--kb-mint)}}
.kb-stage-osk{{position:absolute;display:flex;flex-direction:column;gap:2px;padding:4px;box-sizing:border-box;z-index:6;box-shadow:0 10px 28px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.14)}}
.kb-stage-osk.is-resizing{{box-shadow:0 0 0 1.5px var(--kb-cyan),0 12px 30px rgba(0,0,0,.6)}}
.kb-stage-bar{{position:absolute;top:-15px;left:50%;transform:translateX(-50%);width:86px;height:15px;border-radius:999px;background:rgba(14,19,28,.72);border:1px solid rgba(255,255,255,.16);display:flex;align-items:center;justify-content:center;cursor:grab;touch-action:none}}
.kb-stage-bar::after{{content:"";width:28px;height:3px;border-radius:999px;background:rgba(235,243,252,.65)}}
.kb-stage-rbtn{{position:absolute;right:2px;top:1px;width:12px;height:12px;border-radius:50%;display:flex;align-items:center;justify-content:center;color:rgba(235,243,252,.45);background:transparent;border:1px solid transparent;font-size:8px;cursor:pointer}}
.kb-stage-osk.is-resizing .kb-stage-rbtn{{color:var(--kb-cyan);background:rgba(98,217,245,.15);border-color:rgba(98,217,245,.45)}}
.kb-stage-rh{{position:absolute;bottom:-4px;width:22px;height:22px;background:rgba(12,17,25,.92);border:1.5px solid var(--kb-cyan);color:var(--kb-cyan);display:none;align-items:center;justify-content:center;z-index:10;touch-action:none}}
.kb-stage-osk.is-resizing .kb-stage-rh{{display:flex}}
.kb-stage-rh.bl{{left:-4px;border-radius:6px 8px 6px 10px;cursor:nesw-resize}}
.kb-stage-rh.br{{right:-4px;border-radius:8px 6px 10px 6px;cursor:nwse-resize}}
.kb-srow{{display:flex;gap:2px;flex:1;min-height:0}}
.kb-skey{{flex:1;border-radius:3px;border:1px solid rgba(255,255,255,.11);min-width:0}}
.kb-grid-3{{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}}
.kb-iconic-card{{display:flex;align-items:center;gap:7px;padding:7px 8px;border-radius:11px;background:rgba(255,255,255,.032);border:1px solid var(--kb-line);color:var(--kb-txt);cursor:pointer;min-width:0;transition:border-color .15s,background .15s}}
.kb-iconic-card.active{{background:linear-gradient(135deg,rgba(123,220,197,.16),rgba(98,217,245,.10));border-color:rgba(123,220,197,.48)}}
.kb-ic-title{{font-size:11.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}
.kb-ic-badge{{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;color:var(--kb-sub)}}
.kb-iconic-card.active .kb-ic-badge{{color:var(--kb-mint)}}
.kb-trow{{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:11px;background:rgba(255,255,255,.028);border:1px solid rgba(255,255,255,.07);cursor:pointer;transition:background .15s,border-color .15s}}
.kb-trow.is-disabled{{opacity:.45;cursor:not-allowed}}
.kb-trow:active{{transform:scale(.992)}}
.kb-trow-l{{display:flex;align-items:center;gap:10px;min-width:0}}
.kb-tile-icon{{width:32px;height:32px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.038);color:rgba(149,165,186,.72)}}
.kb-tile-icon.is-on{{background:linear-gradient(135deg,rgba(123,220,197,.2),rgba(98,217,245,.12));border-color:rgba(123,220,197,.48);color:var(--kb-mint);box-shadow:inset 0 1px 0 rgba(255,255,255,.12),0 0 10px rgba(98,217,245,.12)}}
.kb-trow-title{{font-size:13.5px;font-weight:650}}
.kb-trow-r{{display:flex;align-items:center;gap:8px}}
.kb-switch{{width:38px;height:22px;border-radius:999px;background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.14);position:relative;transition:background .16s,border-color .16s;flex-shrink:0}}
.kb-switch::after{{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#cfd9e6;transition:transform .16s cubic-bezier(.22,1,.36,1),background .16s}}
.kb-trow.is-on .kb-switch{{background:rgba(123,220,197,.28);border-color:rgba(123,220,197,.62)}}
.kb-trow.is-on .kb-switch::after{{transform:translateX(16px);background:var(--kb-mint);box-shadow:0 0 8px rgba(123,220,197,.6)}}
@keyframes kbIcoFloat{{0%,100%{{transform:translateY(.7px)}}50%{{transform:translateY(-1.2px)}}}}
@keyframes kbIcoCaret{{0%,100%{{transform:translateX(-2.4px)}}50%{{transform:translateX(2.4px)}}}}
@keyframes kbIcoWave{{0%,100%{{opacity:.34;transform:scaleY(.86)}}50%{{opacity:1;transform:scaleY(1.06)}}}}
@keyframes kbIcoTrail{{0%{{stroke-dashoffset:24}}100%{{stroke-dashoffset:0}}}}
@keyframes kbIcoSparkle{{0%,100%{{opacity:.48;transform:scale(.84)}}50%{{opacity:1;transform:scale(1.12)}}}}
.kb-ficon.is-on .kb-ico-float-card{{animation:kbIcoFloat 2.4s ease-in-out infinite}}
.kb-ficon.is-on .kb-ico-caret{{animation:kbIcoCaret 2.1s ease-in-out infinite}}
.kb-ficon.is-on .kb-ico-wave-l{{transform-origin:center;animation:kbIcoWave 1.45s ease-in-out infinite}}
.kb-ficon.is-on .kb-ico-wave-r{{transform-origin:center;animation:kbIcoWave 1.45s ease-in-out .22s infinite}}
.kb-ficon.is-on .kb-ico-trail-flow{{stroke-dasharray:10 14;animation:kbIcoTrail 1.75s linear infinite}}
.kb-ficon.is-on .kb-ico-trail-tip{{transform-box:fill-box;transform-origin:center;animation:kbIcoSparkle 2s ease-in-out infinite}}
@media (min-width:720px) and (pointer:fine){{
  .app{{max-width:540px;padding-top:14px}}
  .pc-toggle-bar{{display:flex}}
  .deck.pc-collapsed{{display:none}}
}}
</style>
</head>
<body>
<div class="app">
  <div class="topbar">
    <div class="brand"><span id="connDot" class="dot"></span><span>{title}</span></div>
    <div id="modeSeg" class="seg">
      <button type="button" data-mode="live" class="on">⚡ {live_lbl}</button>
      <button type="button" data-mode="draft">📝 {draft_lbl}</button>
    </div>
    <div style="display:flex;gap:6px">
      <button type="button" id="secBtn" class="icon-btn" aria-label="Shield">
        <svg viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="9" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
      </button>
      <button type="button" id="tunerBtn" class="icon-btn" aria-label="{tuner_title}">
        <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2.2"/><line x1="7" y1="8" x2="7.01" y2="8"/><line x1="12" y1="8" x2="12.01" y2="8"/><line x1="17" y1="8" x2="17.01" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="20" x2="16" y2="20"/></svg>
      </button>
    </div>
  </div>

  <div id="viewInput" class="view-in" style="display:flex;flex-direction:column;gap:9px">
    <div class="capsule">
      <input id="inputBox" type="text" lang="{lang}" placeholder="{ph_live}">
      <button type="button" id="pushBtn" class="push-btn">{push_lbl} ↵</button>
    </div>
    <div id="draftGuard" class="guard">
      <span>{guard_txt}</span>
      <div class="guard-acts">
        <button type="button" id="gPush" class="pri">{guard_push}</button>
        <button type="button" id="gClear">{guard_clear}</button>
        <button type="button" id="gStay">{guard_cancel}</button>
      </div>
    </div>
    <div class="pc-toggle-bar">
      <span>{pc_hint_lbl}</span>
      <button type="button" id="pcPadToggle" class="pc-toggle-btn">⌨ {pc_pad_lbl}</button>
    </div>
    <div id="navDeck" class="deck pc-collapsed">
      <div class="act-row">
        <button type="button" class="kbtn" data-rkey="Tab">⇥ Tab</button>
        <button type="button" class="kbtn" data-nav-flip="1" id="navFlipBtn">✥ / 十字</button>
        <button type="button" class="kbtn bs" data-rkey="Backspace">⌫</button>
        <button type="button" class="kbtn ent" data-rkey="Enter">↵ {submit_lbl}</button>
      </div>
      <div id="pad2d" class="pad2d">
        <div class="pad2d-grid"></div>
        <span class="pad2d-hint">{pad_hint}</span>
        <div id="padPuck" class="puck"></div>
      </div>
      <div id="invT" class="inv-t">
        <button type="button" class="kbtn" data-rkey="Home">⇤</button>
        <button type="button" class="kbtn" data-rkey="ArrowUp">↑</button>
        <button type="button" class="kbtn" data-rkey="End">⇥</button>
        <button type="button" class="kbtn" data-rkey="ArrowLeft">←</button>
        <button type="button" class="kbtn" data-rkey="ArrowDown">↓</button>
        <button type="button" class="kbtn" data-rkey="ArrowRight">→</button>
      </div>
    </div>
  </div>

  <div id="viewTuner" class="tuner">
    <div class="kb-card">
      <div class="kb-card-hdr">
        <span style="font-size:13px;font-weight:700">{tuner_title}</span>
        <div style="display:flex;align-items:center;gap:6px">
          <span id="stageReadout" class="kb-mono-tag">54% · 42px</span>
          <button type="button" id="backInputBtn" class="kb-back-btn">← {back_lbl}</button>
        </div>
      </div>
      <div id="deckStage" class="kb-stage-box">
        <div class="kb-stage-hud">
          <span>Steam Deck 16:10</span>
          <span>{stage_hint}</span>
        </div>
        <div class="kb-stage-anchor" data-anc="upper-left" style="left:6px;top:27px"><span></span></div>
        <div class="kb-stage-anchor" data-anc="center-top" style="left:calc(50% - 8px);top:27px"><span></span></div>
        <div class="kb-stage-anchor" data-anc="upper-right" style="right:6px;top:27px"><span></span></div>
        <div class="kb-stage-anchor" data-anc="lower-left" style="left:6px;bottom:5px"><span></span></div>
        <div class="kb-stage-anchor" data-anc="center-bottom" style="left:calc(50% - 8px);bottom:5px"><span></span></div>
        <div class="kb-stage-anchor" data-anc="lower-right" style="right:6px;bottom:5px"><span></span></div>
        <div id="stageOsk" class="kb-stage-osk">
          <div id="stageDragBar" class="kb-stage-bar">
            <div id="stageResizeBtn" class="kb-stage-rbtn">⤡</div>
          </div>
          <div id="stageRows" style="display:flex;flex-direction:column;gap:2px;flex:1"></div>
          <div id="stageBl" class="kb-stage-rh bl">◣</div>
          <div id="stageBr" class="kb-stage-rh br">◢</div>
        </div>
      </div>
      <div class="kb-grid-3" id="presetRow">
        <div class="kb-iconic-card" data-preset="phone-compact">
          <svg width="28" height="18" viewBox="0 0 32 20" fill="none"><rect x=".75" y=".75" width="30.5" height="18.5" rx="3" stroke="currentColor" stroke-opacity=".34" stroke-width="1.2"/><rect x="7.5" y="7.2" width="17" height="10.2" rx="2" fill="#7bdcc5" fill-opacity=".24" stroke="#7bdcc5" stroke-width="1.2"/><line x1="13.5" y1="5.3" x2="18.5" y2="5.3" stroke="#62d9f5" stroke-width="1.1" stroke-linecap="round"/></svg>
          <div style="min-width:0"><div class="kb-ic-title">{p_phone}</div><div class="kb-ic-badge">54% · 10col</div></div>
        </div>
        <div class="kb-iconic-card" data-preset="balanced-float">
          <svg width="28" height="18" viewBox="0 0 32 20" fill="none"><rect x=".75" y=".75" width="30.5" height="18.5" rx="3" stroke="currentColor" stroke-opacity=".34" stroke-width="1.2"/><rect x="4" y="8" width="24" height="9.2" rx="2" fill="#62d9f5" fill-opacity=".2" stroke="#62d9f5" stroke-width="1.2"/><line x1="13.5" y1="6.1" x2="18.5" y2="6.1" stroke="#62d9f5" stroke-width="1.1" stroke-linecap="round"/></svg>
          <div style="min-width:0"><div class="kb-ic-title">{p_bal}</div><div class="kb-ic-badge">76% · Full</div></div>
        </div>
        <div class="kb-iconic-card" data-preset="native-docked">
          <svg width="28" height="18" viewBox="0 0 32 20" fill="none"><rect x=".75" y=".75" width="30.5" height="18.5" rx="3" stroke="currentColor" stroke-opacity=".34" stroke-width="1.2"/><rect x="1.3" y="10.2" width="29.4" height="8.5" rx="1" fill="currentColor" fill-opacity=".2" stroke="currentColor" stroke-opacity=".6" stroke-width="1.1"/></svg>
          <div style="min-width:0"><div class="kb-ic-title">{p_dock}</div><div class="kb-ic-badge">100%</div></div>
        </div>
      </div>
      <div class="kb-grid-3" id="themeRow">
        <div class="kb-iconic-card" data-theme="native-compat">
          <svg width="28" height="18" viewBox="0 0 34 20" fill="none"><rect x=".75" y=".75" width="32.5" height="18.5" rx="4" fill="#23262e" stroke="rgba(255,255,255,.2)"/><rect x="4" y="4.2" width="11" height="11.6" rx="2.5" fill="#0e141b"/><rect x="18.5" y="4.2" width="11.5" height="11.6" rx="2.5" fill="#0e141b" stroke="#62d9f5" stroke-opacity=".7"/><path d="M7.5 11.5 Q 15.5 4.8 25.5 10.5" stroke="#62d9f5" stroke-width="2" stroke-linecap="round"/></svg>
          <div style="min-width:0"><div class="kb-ic-title">{t_native}</div></div>
        </div>
        <div class="kb-iconic-card" data-theme="kb-slate-glass">
          <svg width="28" height="18" viewBox="0 0 34 20" fill="none"><rect x=".75" y=".75" width="32.5" height="18.5" rx="4" fill="#121720" stroke="rgba(255,255,255,.2)"/><rect x="4" y="4.2" width="11" height="11.6" rx="2.5" fill="#202836"/><rect x="18.5" y="4.2" width="11.5" height="11.6" rx="2.5" fill="#202836" stroke="#7bdcc5" stroke-opacity=".7"/><path d="M7.5 11.5 Q 15.5 4.8 25.5 10.5" stroke="#7bdcc5" stroke-width="2" stroke-linecap="round"/></svg>
          <div style="min-width:0"><div class="kb-ic-title">{t_slate}</div></div>
        </div>
        <div class="kb-iconic-card" data-theme="custom">
          <svg width="28" height="18" viewBox="0 0 34 20" fill="none"><rect x=".75" y=".75" width="32.5" height="18.5" rx="4" fill="#181d26" stroke="rgba(255,255,255,.2)"/><rect x="4" y="4.2" width="11" height="11.6" rx="2.5" fill="#232a36"/><rect x="18.5" y="4.2" width="11.5" height="11.6" rx="2.5" fill="#232a36" stroke="#c2a5ff" stroke-opacity=".8"/><path d="M7.5 11.5 Q 15.5 4.8 25.5 10.5" stroke="#c2a5ff" stroke-width="2" stroke-linecap="round"/></svg>
          <div style="min-width:0"><div class="kb-ic-title">{t_custom}</div></div>
        </div>
      </div>
    </div>

    <div class="kb-card" id="qamStack">
      <div class="kb-trow" data-toggle="floating">
        <div class="kb-trow-l"><span class="kb-tile-icon" data-ico="floating"></span><span class="kb-trow-title">{f_float}</span></div>
        <div class="kb-trow-r"><span id="floatBadge" class="kb-mono-tag">54%</span><span class="kb-switch"></span></div>
      </div>
      <div class="kb-trow" data-toggle="spaceCursorEnabled">
        <div class="kb-trow-l"><span class="kb-tile-icon" data-ico="spaceCursorEnabled"></span><span class="kb-trow-title">{f_cursor}</span></div>
        <div class="kb-trow-r"><span class="kb-switch"></span></div>
      </div>
      <div class="kb-trow" data-toggle="swipeEnabled">
        <div class="kb-trow-l"><span class="kb-tile-icon" data-ico="swipeEnabled"></span><span class="kb-trow-title">{f_swipe}</span></div>
        <div class="kb-trow-r"><span id="swipeLockBadge" class="kb-mono-tag" style="display:none">{need_lex_lbl}</span><span class="kb-switch"></span></div>
      </div>
      <div class="kb-trow" data-toggle="voiceEnabled">
        <div class="kb-trow-l"><span class="kb-tile-icon" data-ico="voiceEnabled"></span><span class="kb-trow-title">{f_voice}</span></div>
        <div class="kb-trow-r"><span id="voiceLockBadge" class="kb-mono-tag" style="display:none">{need_voice_lbl}</span><span class="kb-switch"></span></div>
      </div>
    </div>
  </div>
</div>
"##
    );

    out.push_str(&render_companion_script(token, ph_live, ph_draft));
    out.push_str("</body>\n</html>");
    out
}

fn render_companion_script(token: &str, ph_live: &str, ph_draft: &str) -> String {
    format!(
        r##"<script>
(()=>{{
  const BASE="/i/"+{tok:?};
  try{{localStorage.setItem("kb_lan_bookmark_path",BASE);}}catch(_e){{}}
  const ACT_URL=BASE+"/act";
  const CFG_URL=BASE+"/config";
  const BYE_URL=BASE+"/bye";
  const PH_LIVE={ph_live:?};
  const PH_DRAFT={ph_draft:?};

  // Verbatim dual-state animated SVGs from src/FeatureIcons.tsx
  const ICONS={{
    floating:[
      '<svg class="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none"><rect x="1.5" y="2" width="15" height="13.5" rx="2.3" stroke="currentColor" stroke-opacity=".55" stroke-width="1.25"/><rect x="2.2" y="10.4" width="13.6" height="4.4" rx="1" fill="currentColor" fill-opacity=".14" stroke="currentColor" stroke-width="1.2"/><path d="M9 4.6V8.4M9 8.4L7.3 6.8M9 8.4L10.7 6.8" stroke="currentColor" stroke-opacity=".7" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      '<svg class="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none"><rect x="1.5" y="2" width="15" height="13.5" rx="2.3" stroke="currentColor" stroke-opacity=".38" stroke-width="1.25"/><ellipse cx="9" cy="13.2" rx="4.2" ry=".8" fill="currentColor" fill-opacity=".28"/><g class="kb-ico-float-card"><rect x="3.8" y="5.1" width="10.4" height="6.2" rx="1.5" fill="currentColor" fill-opacity=".18" stroke="currentColor" stroke-width="1.35"/><line x1="7.2" y1="4.1" x2="10.8" y2="4.1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><circle cx="6.1" cy="7.5" r=".65" fill="currentColor"/><circle cx="9" cy="7.5" r=".65" fill="currentColor"/><circle cx="11.9" cy="7.5" r=".65" fill="currentColor"/><line x1="6.3" y1="9.6" x2="11.7" y2="9.6" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></g></svg>'
    ],
    spaceCursorEnabled:[
      '<svg class="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none"><path d="M2.5 12.2V14.2C2.5 14.75 2.95 15.2 3.5 15.2H14.5C15.05 15.2 15.5 14.75 15.5 14.2V12.2" stroke="currentColor" stroke-opacity=".55" stroke-width="1.25" stroke-linecap="round"/><line x1="9" y1="4" x2="9" y2="11" stroke="currentColor" stroke-opacity=".45" stroke-width="1.35" stroke-linecap="round"/><line x1="3.5" y1="14.5" x2="14.5" y2="3.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>',
      '<svg class="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none"><path d="M2.5 12.2V14.2C2.5 14.75 2.95 15.2 3.5 15.2H14.5C15.05 15.2 15.5 14.75 15.5 14.2V12.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/><path d="M3.6 7.4L2.1 8.8L3.6 10.2M14.4 7.4L15.9 8.8L14.4 10.2" stroke="currentColor" stroke-opacity=".55" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/><g class="kb-ico-caret"><line x1="9" y1="3.4" x2="9" y2="11.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><line x1="7.3" y1="3.4" x2="10.7" y2="3.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><line x1="7.3" y1="11.4" x2="10.7" y2="11.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></g></svg>'
    ],
    swipeEnabled:[
      '<svg class="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none"><circle cx="3.3" cy="13.2" r="1.2" fill="currentColor" fill-opacity=".4"/><circle cx="14.7" cy="4.8" r="1.2" fill="currentColor" fill-opacity=".4"/><path d="M3.3 13.2C5.2 4.2 8.2 3.8 9.4 8.8C10.5 13.4 13.1 13.2 14.7 4.8" stroke="currentColor" stroke-opacity=".42" stroke-width="1.25" stroke-dasharray="2.2 2.4" stroke-linecap="round"/><line x1="3.5" y1="3.5" x2="14.5" y2="14.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>',
      '<svg class="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none"><circle cx="3.3" cy="13.2" r="1.25" fill="currentColor" fill-opacity=".45"/><circle cx="8.8" cy="5.2" r="1.15" fill="currentColor" fill-opacity=".45"/><path d="M3.3 13.2C5.2 4.2 8.2 3.8 9.4 8.8C10.5 13.4 13.1 13.2 14.7 4.8" stroke="currentColor" stroke-opacity=".28" stroke-width="1.35" stroke-linecap="round"/><path class="kb-ico-trail-flow" d="M3.3 13.2C5.2 4.2 8.2 3.8 9.4 8.8C10.5 13.4 13.1 13.2 14.7 4.8" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"/><circle class="kb-ico-trail-tip" cx="14.7" cy="4.8" r="1.75" fill="currentColor"/></svg>'
    ],
    voiceEnabled:[
      '<svg class="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none"><rect x="6.8" y="2.3" width="4.4" height="7.6" rx="2.2" stroke="currentColor" stroke-opacity=".55" stroke-width="1.25"/><path d="M4.6 8.2C4.6 10.63 6.57 12.6 9 12.6C11.43 12.6 13.4 10.63 13.4 8.2" stroke="currentColor" stroke-opacity=".55" stroke-width="1.25" stroke-linecap="round"/><line x1="9" y1="12.6" x2="9" y2="15.3" stroke="currentColor" stroke-opacity=".55" stroke-width="1.25" stroke-linecap="round"/><line x1="3" y1="14.8" x2="15" y2="3.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
      '<svg class="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none"><rect x="6.8" y="2.3" width="4.4" height="7.6" rx="2.2" fill="currentColor" fill-opacity=".2" stroke="currentColor" stroke-width="1.35"/><path d="M4.6 8.2C4.6 10.63 6.57 12.6 9 12.6C11.43 12.6 13.4 10.63 13.4 8.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><line x1="9" y1="12.6" x2="9" y2="15.3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/><path class="kb-ico-wave-l" d="M2.5 5.4C1.6 6.8 1.6 9.2 2.5 10.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path class="kb-ico-wave-r" d="M15.5 5.4C16.4 6.8 16.4 9.2 15.5 10.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>'
    ]
  }};

  const dot=document.getElementById("connDot");
  const box=document.getElementById("inputBox");
  const pushBtn=document.getElementById("pushBtn");
  const modeSeg=document.getElementById("modeSeg");
  const guard=document.getElementById("draftGuard");
  const secBtn=document.getElementById("secBtn");
  const tunerBtn=document.getElementById("tunerBtn");
  const backInputBtn=document.getElementById("backInputBtn");
  const viewInput=document.getElementById("viewInput");
  const viewTuner=document.getElementById("viewTuner");
  const navDeck=document.getElementById("navDeck");
  const pcPadToggle=document.getElementById("pcPadToggle");
  const navFlipBtn=document.getElementById("navFlipBtn");
  const pad2d=document.getElementById("pad2d");
  const puck=document.getElementById("padPuck");
  const invT=document.getElementById("invT");

  let mode=(localStorage.getItem("kb_lan_mode")==="draft")?"draft":"live";
  let navStyle=(localStorage.getItem("kb_lan_nav")==="keys")?"keys":"pad";
  let sensitive=false;
  let composing=false;
  let lastCompEndAt=0;
  let idleTrimTimer=0;
  let mirrored="";
  let chain=Promise.resolve();

  function vib(ms){{try{{if(navigator.vibrate)navigator.vibrate(ms);}}catch(_e){{}}}}

  function enqueue(payload){{
    chain=chain.then(async()=>{{
      try{{
        const r=await fetch(ACT_URL,{{method:"POST",headers:{{"Content-Type":"application/json"}},body:JSON.stringify(payload),keepalive:true}});
        dot.classList.toggle("err",!r.ok);
      }}catch(_e){{
        dot.classList.add("err");
      }}
    }});
    return chain;
  }}

  function sendKey(key,count=1){{
    enqueue({{op:"key",key,count}});
  }}

  function applyModeUI(){{
    modeSeg.querySelectorAll("button").forEach(b=>b.classList.toggle("on",b.dataset.mode===mode));
    pushBtn.classList.toggle("show",mode==="draft");
    box.placeholder=(mode==="draft")?PH_DRAFT:PH_LIVE;
  }}

  function applyNavUI(){{
    const isKeys=(navStyle==="keys");
    pad2d.classList.toggle("hide",isKeys);
    invT.classList.toggle("show",isKeys);
  }}

  function switchMode(target){{
    if(target===mode)return;
    if(mode==="draft"&&target==="live"&&box.value.length>0){{
      guard.classList.add("show");
      return;
    }}
    guard.classList.remove("show");
    mode=target;
    try{{localStorage.setItem("kb_lan_mode",mode);}}catch(_e){{}}
    mirrored="";
    if(mode==="live")box.value="";
    applyModeUI();
    box.focus();
  }}

  function pushDraft(){{
    const txt=box.value;
    if(!txt)return;
    enqueue({{op:"delta",bs:0,text:txt,sensitive}});
    box.value="";
    mirrored="";
    vib(10);
  }}

  modeSeg.addEventListener("click",(e)=>{{
    const btn=e.target.closest("button[data-mode]");
    if(btn)switchMode(btn.dataset.mode);
  }});
  document.getElementById("gPush").addEventListener("click",()=>{{pushDraft();guard.classList.remove("show");switchMode("live");}});
  document.getElementById("gClear").addEventListener("click",()=>{{box.value="";guard.classList.remove("show");switchMode("live");}});
  document.getElementById("gStay").addEventListener("click",()=>{{guard.classList.remove("show");box.focus();}});
  pushBtn.addEventListener("click",()=>{{pushDraft();box.focus();}});

  // CSS visual masking (-webkit-text-security: disc) avoids macOS EnableSecureEventInput locking OS IME to English!
  secBtn.addEventListener("click",()=>{{
    sensitive=!sensitive;
    secBtn.classList.toggle("on",sensitive);
    box.classList.toggle("is-masked",sensitive);
    box.focus();
  }});

  pcPadToggle.addEventListener("click",()=>{{
    const collapsed=navDeck.classList.toggle("pc-collapsed");
    pcPadToggle.classList.toggle("on",!collapsed);
  }});

  navFlipBtn.addEventListener("click",()=>{{
    navStyle=(navStyle==="pad")?"keys":"pad";
    try{{localStorage.setItem("kb_lan_nav",navStyle);}}catch(_e){{}}
    applyNavUI();
    vib(8);
  }});

  function scheduleIdleTrim(){{
    clearTimeout(idleTrimTimer);
    idleTrimTimer=setTimeout(()=>{{
      if(mode==="live"&&!composing&&box.value.length>120&&box.selectionStart===box.value.length){{
        const tail=Array.from(box.value).slice(-32).join("");
        box.value=tail;
        mirrored=tail;
      }}
    }},2500);
  }}

  function syncLive(){{
    if(mode!=="live"||composing)return;
    const prev=Array.from(mirrored);
    const cur=Array.from(box.value);
    let p=0;
    const lim=Math.min(prev.length,cur.length);
    while(p<lim&&prev[p]===cur[p])p++;
    const bs=prev.length-p;
    const add=cur.slice(p).join("");
    mirrored=box.value;
    if(bs>0||add.length>0){{
      enqueue({{op:"delta",bs,text:add,sensitive}});
    }}
    scheduleIdleTrim();
  }}

  box.addEventListener("compositionstart",()=>{{composing=true;clearTimeout(idleTrimTimer);}});
  box.addEventListener("compositionupdate",()=>{{composing=true;}});
  box.addEventListener("compositionend",()=>{{
    composing=false;
    lastCompEndAt=performance.now();
    queueMicrotask(syncLive);
  }});
  box.addEventListener("input",(e)=>{{
    if(composing||e.isComposing)return;
    if(e.inputType&&(e.inputType.indexOf("Composition")>=0))return;
    if(mode==="live")syncLive();
  }});

  const PASS_KEYS=new Set(["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End","Tab","Delete"]);
  box.addEventListener("keydown",(e)=>{{
    if(composing||e.isComposing||e.keyCode===229||e.which===229||e.key==="Process")return;
    if(performance.now()-lastCompEndAt<80)return;
    const noMod=!e.shiftKey&&!e.ctrlKey&&!e.metaKey;
    if(e.key==="Enter"&&noMod&&!e.altKey){{
      e.preventDefault();
      if(mode==="live"){{
        syncLive();
        box.value="";mirrored="";
        sendKey("Enter",1);
      }}else{{
        pushDraft();
      }}
      return;
    }}
    // Only forward physical navigation/backspace keys directly to Steam Deck when inputBox is empty (or Alt is held),
    // so Mac Rime / Squirrel / Handwriting candidate menus and inline editing never lose their buffer!
    if(box.value.length===0||e.altKey){{
      if(e.key==="Backspace"){{
        e.preventDefault();
        box.value="";mirrored="";
        sendKey("Backspace",1);
        return;
      }}
      if(PASS_KEYS.has(e.key)){{
        e.preventDefault();
        if(box.value.length===0)mirrored="";
        sendKey(e.key,1);
      }}
    }}
  }});

  const REPEAT_SET=new Set(["Backspace","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"]);
  document.querySelectorAll("[data-rkey]").forEach((btn)=>{{
    const key=btn.getAttribute("data-rkey");
    let t1=0,t2=0;
    const clearT=()=>{{clearTimeout(t1);clearInterval(t2);t1=0;t2=0;btn.classList.remove("act");}};
    const trigger=()=>{{
      if(mode==="live"){{syncLive();box.value="";mirrored="";}}
      else if(key==="Enter"&&box.value.length>0){{pushDraft();return;}}
      sendKey(key,1);
      vib(6);
    }};
    btn.addEventListener("pointerdown",(e)=>{{
      e.preventDefault();
      btn.setPointerCapture?.(e.pointerId);
      btn.classList.add("act");
      trigger();
      if(REPEAT_SET.has(key)){{
        t1=setTimeout(()=>{{t2=setInterval(trigger,56);}},250);
      }}
    }});
    btn.addEventListener("pointerup",clearT);
    btn.addEventListener("pointercancel",clearT);
    btn.addEventListener("lostpointercapture",clearT);
  }});

  // 2D Axis-Locked Touchpad
  let pid=-1,sx=0,sy=0,lx=0,ly=0,accX=0,accY=0,axis="";
  function updatePuck(clientX,clientY){{
    const r=pad2d.getBoundingClientRect();
    puck.style.left=Math.max(16,Math.min(r.width-16,clientX-r.left))+"px";
    puck.style.top=Math.max(16,Math.min(r.height-16,clientY-r.top))+"px";
  }}
  pad2d.addEventListener("pointerdown",(e)=>{{
    e.preventDefault();
    pid=e.pointerId;
    pad2d.setPointerCapture?.(pid);
    sx=lx=e.clientX;sy=ly=e.clientY;
    accX=0;accY=0;axis="";
    puck.classList.add("on");
    updatePuck(e.clientX,e.clientY);
  }});
  pad2d.addEventListener("pointermove",(e)=>{{
    if(e.pointerId!==pid)return;
    updatePuck(e.clientX,e.clientY);
    const dx=e.clientX-lx,dy=e.clientY-ly;
    lx=e.clientX;ly=e.clientY;
    const totX=e.clientX-sx,totY=e.clientY-sy;
    if(!axis&&Math.hypot(totX,totY)>=10){{
      axis=(Math.abs(totX)>=1.25*Math.abs(totY))?"x":((Math.abs(totY)>=1.25*Math.abs(totX))?"y":"x");
    }}
    if(axis==="x"){{
      accX+=dx;
      const steps=Math.trunc(accX/16);
      if(steps!==0){{
        accX-=steps*16;
        if(mode==="live"){{syncLive();box.value="";mirrored="";}}
        sendKey(steps>0?"ArrowRight":"ArrowLeft",Math.min(12,Math.abs(steps)));
        vib(5);
      }}
    }}else if(axis==="y"){{
      accY+=dy;
      const steps=Math.trunc(accY/24);
      if(steps!==0){{
        accY-=steps*24;
        if(mode==="live"){{syncLive();box.value="";mirrored="";}}
        sendKey(steps>0?"ArrowDown":"ArrowUp",Math.min(8,Math.abs(steps)));
        vib(7);
      }}
    }}
  }});
  const endPad=(e)=>{{if(e.pointerId===pid){{pid=-1;axis="";puck.classList.remove("on");}}}};
  pad2d.addEventListener("pointerup",endPad);
  pad2d.addEventListener("pointercancel",endPad);

  // Layer 2: Authentic Steam Deck 16:10 Stage + Stacked QAM Dual-State Icon ToggleRows
  const deckStage=document.getElementById("deckStage");
  const stageOsk=document.getElementById("stageOsk");
  const stageRows=document.getElementById("stageRows");
  const stageDragBar=document.getElementById("stageDragBar");
  const stageResizeBtn=document.getElementById("stageResizeBtn");
  const stageReadout=document.getElementById("stageReadout");
  const floatBadge=document.getElementById("floatBadge");

  let curCfg=null,cfgTimer=0,stageResizeUnlocked=false,lastCols=0;

  function buildStageRows(cols){{
    if(lastCols===cols)return;
    lastCols=cols;
    stageRows.innerHTML="";
    const counts=cols===10?[10,10,9,9,5]:[14,14,13,12,7];
    counts.forEach((n,ri)=>{{
      const row=document.createElement("div");
      row.className="kb-srow";
      for(let i=0;i<n;i++){{
        const k=document.createElement("div");
        k.className="kb-skey";
        if(ri===4&&i===Math.floor(n/2))k.style.flex="3.6";
        row.appendChild(k);
      }}
      stageRows.appendChild(row);
    }});
  }}

  function setToggleIcon(name,on){{
    const row=document.querySelector(`[data-toggle="${{name}}"]`);
    const ico=document.querySelector(`[data-ico="${{name}}"]`);
    if(row)row.classList.toggle("is-on",!!on);
    if(ico){{
      ico.classList.toggle("is-on",!!on);
      ico.innerHTML=ICONS[name][on?1:0];
    }}
  }}

  function renderStageGeometry(ap){{
    const sr=deckStage.getBoundingClientRect();
    const sw=sr.width||320,sh=sr.height||200;
    const hudH=24;
    const fl=!!ap.floating;
    const wPct=fl?(ap.widthPct||54):100;
    const kH=fl?(ap.keyHeightPx||42):44;
    const cols=(fl&&ap.compactLayout)?10:14;
    buildStageRows(cols);

    const th=ap.themeId||"native-compat";
    const bgRgb=th==="kb-slate-glass"?"18,23,32":(th==="custom"?"24,29,38":"35,38,46");
    const keyRgb=th==="kb-slate-glass"?"32,40,54":(th==="custom"?"35,42,54":"14,20,27");
    stageOsk.style.background=`rgba(${{bgRgb}},${{fl?(ap.bgOpacity??0.92):1}})`;
    stageRows.querySelectorAll(".kb-skey").forEach(k=>{{
      k.style.background=`rgba(${{keyRgb}},${{fl?(ap.keyOpacity??0.94):1}})`;
    }});

    stageDragBar.style.display=fl?"flex":"none";
    if(!fl){{
      stageResizeUnlocked=false;
      stageOsk.classList.remove("is-resizing");
      const hPx=Math.round(sh*0.44);
      stageOsk.style.width="100%";
      stageOsk.style.height=hPx+"px";
      stageOsk.style.left="0px";
      stageOsk.style.top=(sh-hPx)+"px";
      stageOsk.style.borderRadius="0px";
    }}else{{
      const oskW=Math.round(sw*(wPct/100));
      const oskH=Math.max(54,Math.min(sh-hudH-10,Math.round(sh*0.43*(kH/44))));
      const pad=5,minX=pad,maxX=Math.max(minX,sw-oskW-pad);
      const minY=hudH+16,maxY=Math.max(minY,sh-oskH-pad);
      let nx=ap.customX??0.5,ny=ap.customY??0.96;
      const anc=ap.anchor||"center-bottom";
      if(anc==="center-bottom"){{nx=0.5;ny=1;}}
      else if(anc==="center-top"){{nx=0.5;ny=0;}}
      else if(anc==="lower-left"){{nx=0;ny=1;}}
      else if(anc==="lower-right"){{nx=1;ny=1;}}
      else if(anc==="upper-left"){{nx=0;ny=0;}}
      else if(anc==="upper-right"){{nx=1;ny=0;}}
      stageOsk.style.width=oskW+"px";
      stageOsk.style.height=oskH+"px";
      stageOsk.style.left=Math.round(minX+nx*(maxX-minX))+"px";
      stageOsk.style.top=Math.round(minY+ny*(maxY-minY))+"px";
      stageOsk.style.borderRadius="9px";
    }}
    stageReadout.textContent=fl?`${{wPct}}% · ${{kH}}px`:"100% · 44px";
    floatBadge.textContent=`${{wPct}}%`;
    floatBadge.style.display=fl?"inline-block":"none";
    document.querySelectorAll("[data-anc]").forEach(d=>{{
      d.style.display=fl?"flex":"none";
      d.classList.toggle("active",fl&&d.dataset.anc===(ap.anchor||"center-bottom"));
    }});
  }}

  function renderCfg(cfg){{
    if(!cfg)return;
    curCfg=cfg;
    const ap=cfg.appearance||{{}};
    const pi=cfg.pillars||{{}};
    const preset=!ap.floating?"native-docked":(ap.layoutPreset||"custom");
    document.querySelectorAll("[data-preset]").forEach(b=>b.classList.toggle("active",b.dataset.preset===preset));
    document.querySelectorAll("[data-theme]").forEach(b=>b.classList.toggle("active",b.dataset.theme===ap.themeId));
    const swipeOk=pi.swipeCanEnable!==false;
    const swRow=document.querySelector('[data-toggle="swipeEnabled"]');
    const swBadge=document.getElementById("swipeLockBadge");
    if(swRow)swRow.classList.toggle("is-disabled",!swipeOk);
    if(swBadge)swBadge.style.display=swipeOk?"none":"inline-block";
    const voiceOk=pi.voiceCanEnable!==false;
    const vcRow=document.querySelector('[data-toggle="voiceEnabled"]');
    const vcBadge=document.getElementById("voiceLockBadge");
    if(vcRow)vcRow.classList.toggle("is-disabled",!voiceOk);
    if(vcBadge)vcBadge.style.display=voiceOk?"none":"inline-block";
    setToggleIcon("floating",!!ap.floating);
    setToggleIcon("spaceCursorEnabled",!!pi.spaceCursorEnabled);
    setToggleIcon("swipeEnabled",swipeOk&&!!pi.swipeEnabled);
    setToggleIcon("voiceEnabled",voiceOk&&!!pi.voiceEnabled);
    renderStageGeometry(ap);
  }}

  async function loadCfg(){{
    try{{
      const r=await fetch(CFG_URL);
      const d=await r.json();
      if(d.ok&&d.config)renderCfg(d.config);
    }}catch(_e){{}}
  }}

  async function postCfg(patch){{
    try{{
      const r=await fetch(CFG_URL,{{method:"POST",headers:{{"Content-Type":"application/json"}},body:JSON.stringify(patch)}});
      const d=await r.json();
      if(d.ok&&d.config)renderCfg(d.config);
    }}catch(_e){{}}
  }}

  function scheduleApPatch(apPatch){{
    if(curCfg&&curCfg.appearance){{
      Object.assign(curCfg.appearance,apPatch);
      renderStageGeometry(curCfg.appearance);
    }}
    clearTimeout(cfgTimer);
    cfgTimer=setTimeout(()=>postCfg({{appearance:apPatch}}),60);
  }}

  function setTunerOpen(open){{
    tunerBtn.classList.toggle("on",open);
    viewInput.classList.toggle("hide",open);
    viewTuner.classList.toggle("show",open);
    if(open)loadCfg();
    else box.focus();
  }}

  tunerBtn.addEventListener("click",()=>setTunerOpen(!viewTuner.classList.contains("show")));
  backInputBtn.addEventListener("click",()=>setTunerOpen(false));

  document.getElementById("presetRow").addEventListener("click",(e)=>{{
    const b=e.target.closest("[data-preset]");
    if(b){{vib(8);postCfg({{preset:b.dataset.preset}});}}
  }});
  document.getElementById("themeRow").addEventListener("click",(e)=>{{
    const b=e.target.closest("[data-theme]");
    if(b){{vib(8);postCfg({{appearance:{{themeId:b.dataset.theme}}}});}}
  }});
  deckStage.querySelectorAll("[data-anc]").forEach(d=>{{
    d.addEventListener("click",()=>{{vib(6);postCfg({{appearance:{{anchor:d.dataset.anc}}}});}});
  }});

  document.getElementById("qamStack").addEventListener("click",(e)=>{{
    const row=e.target.closest("[data-toggle]");
    if(!row||!curCfg)return;
    const k=row.dataset.toggle;
    vib(8);
    if(k==="floating"){{
      const next=!(curCfg.appearance&&curCfg.appearance.floating);
      if(next&&(!curCfg.appearance.layoutPreset||curCfg.appearance.layoutPreset==="native-docked")){{
        postCfg({{preset:"phone-compact"}});
      }}else{{
        postCfg({{appearance:{{floating:next}}}});
      }}
    }}else{{
      if(k==="swipeEnabled"&&curCfg.pillars&&curCfg.pillars.swipeCanEnable===false)return;
      if(k==="voiceEnabled"&&curCfg.pillars&&curCfg.pillars.voiceCanEnable===false)return;
      const next=!(curCfg.pillars&&curCfg.pillars[k]);
      postCfg({{pillars:{{[k]:next}}}});
    }}
  }});

  // Interactive 16:10 Stage Dragbar Move + Dual-Corner Resize
  stageResizeBtn.addEventListener("pointerdown",(e)=>{{
    e.preventDefault();e.stopPropagation();
    stageResizeUnlocked=!stageResizeUnlocked;
    stageOsk.classList.toggle("is-resizing",stageResizeUnlocked);
    vib(8);
  }});

  let sDrag=null;
  stageDragBar.addEventListener("pointerdown",(e)=>{{
    if(e.target.closest("#stageResizeBtn")||!curCfg?.appearance?.floating)return;
    e.preventDefault();e.stopPropagation();
    stageDragBar.setPointerCapture?.(e.pointerId);
    const sr=deckStage.getBoundingClientRect();
    const or=stageOsk.getBoundingClientRect();
    sDrag={{kind:"move",pid:e.pointerId,sx:e.clientX,sy:e.clientY,sl:or.left-sr.left,st:or.top-sr.top,ow:or.width,oh:or.height,sw:sr.width,sh:sr.height,moved:false}};
  }});

  ["bl","br"].forEach(corner=>{{
    const h=document.getElementById(corner==="bl"?"stageBl":"stageBr");
    h.addEventListener("pointerdown",(e)=>{{
      if(!stageResizeUnlocked||!curCfg?.appearance?.floating)return;
      e.preventDefault();e.stopPropagation();
      h.setPointerCapture?.(e.pointerId);
      const sr=deckStage.getBoundingClientRect();
      const or=stageOsk.getBoundingClientRect();
      sDrag={{
        kind:corner,pid:e.pointerId,sx:e.clientX,sy:e.clientY,
        sl:or.left-sr.left,srRight:(or.left-sr.left)+or.width,st:or.top-sr.top,
        ow:or.width,oh:or.height,sw:sr.width,sh:sr.height,
        w0:curCfg.appearance.widthPct||54,k0:curCfg.appearance.keyHeightPx||42
      }};
    }});
  }});

  window.addEventListener("pointermove",(e)=>{{
    if(!sDrag||e.pointerId!==sDrag.pid)return;
    const dx=e.clientX-sDrag.sx,dy=e.clientY-sDrag.sy;
    const pad=5,hudH=24;
    if(sDrag.kind==="move"){{
      if(!sDrag.moved&&Math.hypot(dx,dy)<4)return;
      sDrag.moved=true;
      const minX=pad,maxX=Math.max(minX,sDrag.sw-sDrag.ow-pad);
      const minY=hudH+16,maxY=Math.max(minY,sDrag.sh-sDrag.oh-pad);
      const nl=Math.max(minX,Math.min(maxX,sDrag.sl+dx));
      const nt=Math.max(minY,Math.min(maxY,sDrag.st+dy));
      const cx=maxX>minX?Number(((nl-minX)/(maxX-minX)).toFixed(4)):0.5;
      const cy=maxY>minY?Number(((nt-minY)/(maxY-minY)).toFixed(4)):0.96;
      scheduleApPatch({{anchor:"custom",customX:cx,customY:cy}});
    }}else{{
      const rawW=sDrag.kind==="br"?(sDrag.ow+dx):(sDrag.ow-dx);
      const nextWPct=Math.max(44,Math.min(100,Math.round((rawW/Math.max(1,sDrag.sw))*100)));
      const nextKH=Math.max(30,Math.min(54,Math.round(sDrag.k0+(dy/Math.max(1,sDrag.sh))*95)));
      const oskW=Math.round(sDrag.sw*(nextWPct/100));
      const oskH=Math.max(54,Math.min(sDrag.sh-hudH-10,Math.round(sDrag.sh*0.43*(nextKH/44))));
      const minX=pad,maxX=Math.max(minX,sDrag.sw-oskW-pad);
      const minY=hudH+16,maxY=Math.max(minY,sDrag.sh-oskH-pad);
      const nl=sDrag.kind==="br"?Math.max(minX,Math.min(maxX,sDrag.sl)):Math.max(minX,Math.min(maxX,sDrag.srRight-oskW));
      const nt=Math.max(minY,Math.min(maxY,sDrag.st));
      const cx=maxX>minX?Number(((nl-minX)/(maxX-minX)).toFixed(4)):0.5;
      const cy=maxY>minY?Number(((nt-minY)/(maxY-minY)).toFixed(4)):0.96;
      scheduleApPatch({{widthPct:nextWPct,keyHeightPx:nextKH,anchor:"custom",customX:cx,customY:cy}});
    }}
  }});
  const endStageDrag=(e)=>{{
    if(!sDrag||e.pointerId!==sDrag.pid)return;
    sDrag=null;
  }};
  window.addEventListener("pointerup",endStageDrag);
  window.addEventListener("pointercancel",endStageDrag);

  setInterval(()=>enqueue({{op:"ping"}}),20000);
  window.addEventListener("pagehide",()=>{{
    try{{navigator.sendBeacon(BYE_URL,"{{}}");}}catch(_e){{}}
  }});

  // Hydrate initial icon states even before /config roundtrip
  setToggleIcon("floating",true);
  setToggleIcon("spaceCursorEnabled",true);
  setToggleIcon("swipeEnabled",false);
  setToggleIcon("voiceEnabled",false);
  applyModeUI();
  applyNavUI();
  requestAnimationFrame(()=>{{try{{box.focus();}}catch(_e){{}}}});
}})();
</script>
"##,
        tok = token,
        ph_live = ph_live,
        ph_draft = ph_draft,
    )
}
