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
body{{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;background:#0d1117;color:#e8eef7;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:16px}}
.card{{width:100%;max-width:340px;background:#151c26;border:1px solid rgba(98,217,245,.22);border-radius:18px;padding:22px 20px;display:flex;flex-direction:column;gap:14px;box-shadow:0 16px 40px rgba(0,0,0,.45)}}
.hdr{{display:flex;align-items:center;gap:10px;font-weight:700;font-size:16px}}
.dot{{width:10px;height:10px;border-radius:50%;background:#62d9f5;box-shadow:0 0 10px #62d9f5}}
.sub{{font-size:12.5px;color:#8fa1b8}}
.pin-in{{width:100%;height:52px;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:#0c1118;color:#62d9f5;font-size:26px;font-weight:700;letter-spacing:10px;text-align:center;outline:none;font-variant-numeric:tabular-nums}}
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
  <input id="pinInput" class="pin-in" type="tel" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="one-time-code" placeholder="••••" autofocus>
  <button id="pinBtn" class="btn" type="submit">{btn}</button>
  <div id="pinMsg" class="msg"></div>
</form>
<script>
(()=>{{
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
    let ph_live = if is_en { "Type or dictate -> streams live..." } else { "输入或语音 -> 逐字实时上屏..." };
    let ph_draft = if is_en { "Compose draft -> Enter / Push..." } else { "编辑草稿 -> 回车或点击推送..." };
    let push_lbl = if is_en { "Push" } else { "推送" };
    let guard_txt = if is_en { "Unpushed draft:" } else { "草稿未发送：" };
    let guard_push = if is_en { "Push & Live" } else { "推送并切换" };
    let guard_clear = if is_en { "Clear" } else { "清空切换" };
    let guard_cancel = if is_en { "Stay" } else { "保留" };
    let pad_hint = if is_en { "2D Scrub · Slide H / V" } else { "触控板 · 横滑光标 / 竖滑焦点" };
    let pc_pad_lbl = if is_en { "Touch Controls" } else { "虚拟触控盘" };
    let submit_lbl = if is_en { "Enter" } else { "回车" };
    let tuner_title = if is_en { "Keyboard Tuner" } else { "键盘调参" };
    let back_lbl = if is_en { "Input" } else { "返回输入" };
    let p_phone = if is_en { "54% Compact" } else { "54% 紧凑" };
    let p_bal = if is_en { "76% Float" } else { "76% 悬浮" };
    let p_dock = if is_en { "100% Dock" } else { "100% 停靠" };
    let l_width = if is_en { "Width" } else { "宽度" };
    let l_keyh = if is_en { "Key Height" } else { "键高" };
    let l_bgop = if is_en { "Backplate" } else { "背板透明" };
    let l_keyop = if is_en { "Key Opacity" } else { "按键透明" };
    let t_native = if is_en { "Native" } else { "原生" };
    let t_slate = if is_en { "Glass" } else { "毛玻璃" };
    let t_custom = if is_en { "Custom" } else { "自定义" };
    let f_swipe = if is_en { "Swipe" } else { "滑行" };
    let f_cursor = if is_en { "Cursor" } else { "光标" };
    let f_voice = if is_en { "Voice" } else { "语音" };

    let mut out = format!(
        r##"<!DOCTYPE html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<title>{page_title}</title>
<style>
:root{{--bg:#0c1017;--card:#151c27;--line:rgba(255,255,255,.10);--cyan:#62d9f5;--txt:#eaf0f8;--sub:#8a9bb3}}
*{{box-sizing:border-box;-webkit-tap-highlight-color:transparent;user-select:none}}
input,textarea{{user-select:text}}
body{{margin:0;min-height:100dvh;background:var(--bg);color:var(--txt);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;display:flex;justify-content:center;padding:10px 12px env(safe-area-inset-bottom,12px)}}
.app{{width:100%;max-width:480px;display:flex;flex-direction:column;gap:10px}}
.topbar{{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 2px}}
.brand{{display:flex;align-items:center;gap:7px;font-weight:700;font-size:14px}}
.dot{{width:8px;height:8px;border-radius:50%;background:#35d48b;box-shadow:0 0 8px #35d48b;transition:background .2s}}
.dot.err{{background:#ff5c70;box-shadow:0 0 8px #ff5c70}}
.seg{{display:inline-flex;background:#111722;border:1px solid var(--line);border-radius:10px;padding:2px;gap:2px}}
.seg button{{border:none;background:transparent;color:var(--sub);font-size:12px;font-weight:600;padding:5px 10px;border-radius:8px;cursor:pointer;display:flex;align-items:center;gap:4px}}
.seg button.on{{background:rgba(98,217,245,.18);color:var(--cyan)}}
.icon-btn{{width:34px;height:34px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--txt);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0}}
.icon-btn.on{{border-color:var(--cyan);color:var(--cyan);background:rgba(98,217,245,.14)}}
.icon-btn svg{{width:17px;height:17px;stroke:currentColor;fill:none;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}}
.capsule{{display:flex;align-items:center;gap:6px;background:var(--card);border:1.5px solid rgba(98,217,245,.28);border-radius:14px;padding:4px 6px 4px 12px;min-height:46px;transition:border-color .15s}}
.capsule:focus-within{{border-color:var(--cyan);box-shadow:0 0 0 3px rgba(98,217,245,.14)}}
#inputBox{{flex:1;min-width:0;height:36px;border:none;outline:none;background:transparent;color:var(--txt);font-size:16px}}
#inputBox::placeholder{{color:#5f7087;font-size:13.5px}}
.push-btn{{height:34px;padding:0 12px;border-radius:10px;border:none;background:linear-gradient(135deg,#2bb3d6,#1a82b5);color:#fff;font-weight:700;font-size:13px;cursor:pointer;display:none;align-items:center;gap:4px;white-space:nowrap}}
.push-btn.show{{display:inline-flex}}
.guard{{display:none;align-items:center;justify-content:space-between;gap:6px;background:rgba(245,176,66,.13);border:1px solid rgba(245,176,66,.4);border-radius:12px;padding:7px 10px;font-size:12px}}
.guard.show{{display:flex}}
.guard-acts{{display:flex;gap:5px}}
.guard-acts button{{border:1px solid var(--line);background:#182130;color:var(--txt);border-radius:8px;padding:4px 8px;font-size:11.5px;font-weight:600;cursor:pointer}}
.guard-acts button.pri{{background:#2bb3d6;border-color:#2bb3d6;color:#fff}}
.pc-toggle-bar{{display:none;justify-content:space-between;align-items:center;font-size:11.5px;color:var(--sub);padding:0 2px}}
.pc-toggle-btn{{border:1px solid var(--line);background:var(--card);color:var(--sub);border-radius:8px;padding:4px 9px;font-size:11.5px;cursor:pointer}}
.pc-toggle-btn.on{{color:var(--cyan);border-color:rgba(98,217,245,.4)}}
.deck{{display:flex;flex-direction:column;gap:8px}}
.deck-head{{display:flex;align-items:center;justify-content:space-between;gap:8px}}
.act-row{{display:grid;grid-template-columns:1fr 1fr 1.35fr 1.35fr;gap:7px}}
.kbtn{{height:44px;border-radius:12px;border:1px solid var(--line);background:var(--card);color:var(--txt);font-size:13.5px;font-weight:600;display:flex;align-items:center;justify-content:center;gap:5px;cursor:pointer;touch-action:manipulation}}
.kbtn:active,.kbtn.act{{background:rgba(98,217,245,.2);border-color:var(--cyan);transform:scale(.98)}}
.kbtn.bs{{color:#ff9aa6;border-color:rgba(255,120,138,.24)}}
.kbtn.ent{{background:linear-gradient(135deg,rgba(43,179,214,.28),rgba(26,130,181,.28));border-color:rgba(98,217,245,.4);color:var(--cyan)}}
.pad2d{{position:relative;height:132px;border-radius:16px;background:radial-gradient(circle at 50% 50%,rgba(98,217,245,.10),rgba(21,28,39,.95) 72%);border:1px solid rgba(98,217,245,.24);display:flex;align-items:center;justify-content:center;touch-action:none;overflow:hidden}}
.pad2d-grid{{position:absolute;inset:0;background-image:linear-gradient(rgba(255,255,255,.04) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.04) 1px,transparent 1px);background-size:24px 24px;pointer-events:none}}
.pad2d-hint{{font-size:12px;color:var(--sub);pointer-events:none;z-index:1}}
.puck{{position:absolute;width:30px;height:30px;border-radius:50%;background:rgba(98,217,245,.28);border:1.5px solid var(--cyan);box-shadow:0 0 14px rgba(98,217,245,.55);transform:translate(-50%,-50%);left:50%;top:50%;opacity:0;transition:opacity .15s;pointer-events:none}}
.puck.on{{opacity:1}}
.inv-t{{display:none;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(2,46px);gap:7px}}
.inv-t.show{{display:grid}}
.pad2d.hide{{display:none}}
.tuner{{display:none;flex-direction:column;gap:10px}}
.tuner.show{{display:flex}}
.view-in.hide{{display:none}}
.tcard{{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:11px 12px;display:flex;flex-direction:column;gap:9px}}
.pgrid{{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}}
.pbtn{{height:36px;border-radius:10px;border:1px solid var(--line);background:#101620;color:var(--sub);font-size:12px;font-weight:600;cursor:pointer}}
.pbtn.on{{border-color:var(--cyan);color:var(--cyan);background:rgba(98,217,245,.15)}}
.srow{{display:flex;flex-direction:column;gap:3px}}
.slbl{{display:flex;justify-content:space-between;font-size:12px;color:var(--sub)}}
.slbl b{{color:var(--cyan);font-variant-numeric:tabular-nums}}
input[type=range]{{width:100%;accent-color:#62d9f5;height:22px;margin:0}}
@media (min-width:720px) and (pointer:fine){{
  .app{{max-width:560px;padding-top:16px}}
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
        <svg viewBox="0 0 24 24"><line x1="4" y1="7" x2="20" y2="7"/><circle cx="9" cy="7" r="2.2"/><line x1="4" y1="17" x2="20" y2="17"/><circle cx="15" cy="17" r="2.2"/></svg>
      </button>
    </div>
  </div>

  <div id="viewInput" class="view-in" style="display:flex;flex-direction:column;gap:9px">
    <div class="capsule">
      <input id="inputBox" type="text" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="{ph_live}">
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
      <span>PC Keys: Arrow / Home / End / Tab / Backspace / Enter</span>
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
    <div class="tcard">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <b style="font-size:13.5px">{tuner_title}</b>
        <button type="button" id="backInputBtn" class="pbtn" style="padding:0 10px;height:30px">← {back_lbl}</button>
      </div>
      <div class="pgrid" id="presetRow">
        <button type="button" class="pbtn" data-preset="phone-compact">{p_phone}</button>
        <button type="button" class="pbtn" data-preset="balanced-float">{p_bal}</button>
        <button type="button" class="pbtn" data-preset="native-docked">{p_dock}</button>
      </div>
    </div>
    <div class="tcard">
      <div class="srow">
        <div class="slbl"><span>{l_width}</span><b id="vWidth">76%</b></div>
        <input id="sWidth" type="range" min="44" max="100" step="1" value="76">
      </div>
      <div class="srow">
        <div class="slbl"><span>{l_keyh}</span><b id="vKeyH">42px</b></div>
        <input id="sKeyH" type="range" min="30" max="54" step="1" value="42">
      </div>
      <div class="srow">
        <div class="slbl"><span>{l_bgop}</span><b id="vBgOp">92%</b></div>
        <input id="sBgOp" type="range" min="5" max="100" step="1" value="92">
      </div>
      <div class="srow">
        <div class="slbl"><span>{l_keyop}</span><b id="vKeyOp">94%</b></div>
        <input id="sKeyOp" type="range" min="15" max="100" step="1" value="94">
      </div>
    </div>
    <div class="tcard">
      <div class="pgrid" id="themeRow">
        <button type="button" class="pbtn" data-theme="native-compat">{t_native}</button>
        <button type="button" class="pbtn" data-theme="kb-slate-glass">{t_slate}</button>
        <button type="button" class="pbtn" data-theme="custom">{t_custom}</button>
      </div>
      <div class="pgrid" id="pillarRow">
        <button type="button" class="pbtn" data-pillar="swipeEnabled">〰 {f_swipe}</button>
        <button type="button" class="pbtn" data-pillar="spaceCursorEnabled">⇔ {f_cursor}</button>
        <button type="button" class="pbtn" data-pillar="voiceEnabled">🎙 {f_voice}</button>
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
  const ACT_URL=BASE+"/act";
  const CFG_URL=BASE+"/config";
  const BYE_URL=BASE+"/bye";
  const PH_LIVE={ph_live:?};
  const PH_DRAFT={ph_draft:?};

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
  document.getElementById("gPush").addEventListener("click",()=>{{
    pushDraft();
    guard.classList.remove("show");
    switchMode("live");
  }});
  document.getElementById("gClear").addEventListener("click",()=>{{
    box.value="";
    guard.classList.remove("show");
    switchMode("live");
  }});
  document.getElementById("gStay").addEventListener("click",()=>{{
    guard.classList.remove("show");
    box.focus();
  }});
  pushBtn.addEventListener("click",()=>{{pushDraft();box.focus();}});

  secBtn.addEventListener("click",()=>{{
    sensitive=!sensitive;
    secBtn.classList.toggle("on",sensitive);
    box.type=sensitive?"password":"text";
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

  function syncLive(){{
    if(mode!=="live"||composing)return;
    const prev=Array.from(mirrored);
    const cur=Array.from(box.value);
    let p=0;
    const lim=Math.min(prev.length,cur.length);
    while(p<lim&&prev[p]===cur[p])p++;
    const bs=prev.length-p;
    const add=cur.slice(p).join("");
    if(bs>0||add.length>0){{
      enqueue({{op:"delta",bs,text:add,sensitive}});
    }}
    if(cur.length>32){{
      const tail=cur.slice(cur.length-16).join("");
      box.value=tail;
      mirrored=tail;
    }}else{{
      mirrored=box.value;
    }}
  }}

  box.addEventListener("compositionstart",()=>{{composing=true;}});
  box.addEventListener("compositionend",()=>{{composing=false;syncLive();}});
  box.addEventListener("input",()=>{{if(!composing&&mode==="live")syncLive();}});

  const PASS_KEYS=new Set(["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End","Tab","Delete"]);
  box.addEventListener("keydown",(e)=>{{
    if(composing||e.isComposing)return;
    if(mode==="live"){{
      if(e.key==="Enter"){{
        e.preventDefault();
        box.value="";mirrored="";
        sendKey("Enter",1);
        return;
      }}
      if(e.key==="Backspace"&&box.value.length===0){{
        e.preventDefault();
        mirrored="";
        sendKey("Backspace",1);
        return;
      }}
      if(PASS_KEYS.has(e.key)){{
        e.preventDefault();
        box.value="";mirrored="";
        sendKey(e.key,1);
      }}
    }}else{{
      if(e.key==="Enter"&&!e.shiftKey&&!e.altKey&&!e.ctrlKey&&!e.metaKey){{
        e.preventDefault();
        pushDraft();
        return;
      }}
      if(box.value.length===0&&(PASS_KEYS.has(e.key)||e.key==="Backspace")){{
        e.preventDefault();
        sendKey(e.key,1);
      }}
    }}
  }});

  // Repeat-capable virtual action & arrow buttons
  const REPEAT_SET=new Set(["Backspace","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"]);
  document.querySelectorAll("[data-rkey]").forEach((btn)=>{{
    const key=btn.getAttribute("data-rkey");
    let t1=0,t2=0;
    const clearT=()=>{{clearTimeout(t1);clearInterval(t2);t1=0;t2=0;btn.classList.remove("act");}};
    const trigger=()=>{{
      if(mode==="live"){{box.value="";mirrored="";}}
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
    const x=Math.max(16,Math.min(r.width-16,clientX-r.left));
    const y=Math.max(16,Math.min(r.height-16,clientY-r.top));
    puck.style.left=x+"px";
    puck.style.top=y+"px";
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
        if(mode==="live"){{box.value="";mirrored="";}}
        sendKey(steps>0?"ArrowRight":"ArrowLeft",Math.min(12,Math.abs(steps)));
        vib(5);
      }}
    }}else if(axis==="y"){{
      accY+=dy;
      const steps=Math.trunc(accY/24);
      if(steps!==0){{
        accY-=steps*24;
        if(mode==="live"){{box.value="";mirrored="";}}
        sendKey(steps>0?"ArrowDown":"ArrowUp",Math.min(8,Math.abs(steps)));
        vib(7);
      }}
    }}
  }});
  const endPad=(e)=>{{
    if(e.pointerId!==pid)return;
    pid=-1;axis="";
    puck.classList.remove("on");
  }};
  pad2d.addEventListener("pointerup",endPad);
  pad2d.addEventListener("pointercancel",endPad);

  // 2nd-Layer Remote Keyboard Tuner
  let curCfg=null,cfgTimer=0;
  const sWidth=document.getElementById("sWidth"),vWidth=document.getElementById("vWidth");
  const sKeyH=document.getElementById("sKeyH"),vKeyH=document.getElementById("vKeyH");
  const sBgOp=document.getElementById("sBgOp"),vBgOp=document.getElementById("vBgOp");
  const sKeyOp=document.getElementById("sKeyOp"),vKeyOp=document.getElementById("vKeyOp");

  function renderCfg(cfg){{
    if(!cfg)return;
    curCfg=cfg;
    const ap=cfg.appearance||{{}};
    const pi=cfg.pillars||{{}};
    const preset=!ap.floating?"native-docked":(ap.layoutPreset||"custom");
    document.querySelectorAll("[data-preset]").forEach(b=>b.classList.toggle("on",b.dataset.preset===preset));
    document.querySelectorAll("[data-theme]").forEach(b=>b.classList.toggle("on",b.dataset.theme===ap.themeId));
    document.querySelectorAll("[data-pillar]").forEach(b=>b.classList.toggle("on",!!pi[b.dataset.pillar]));
    if(typeof ap.widthPct==="number"){{sWidth.value=ap.widthPct;vWidth.textContent=ap.widthPct+"%";}}
    if(typeof ap.keyHeightPx==="number"){{sKeyH.value=ap.keyHeightPx;vKeyH.textContent=ap.keyHeightPx+"px";}}
    if(typeof ap.bgOpacity==="number"){{const p=Math.round(ap.bgOpacity*100);sBgOp.value=p;vBgOp.textContent=p+"%";}}
    if(typeof ap.keyOpacity==="number"){{const p=Math.round(ap.keyOpacity*100);sKeyOp.value=p;vKeyOp.textContent=p+"%";}}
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

  function scheduleAppearancePatch(apPatch){{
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
  document.getElementById("pillarRow").addEventListener("click",(e)=>{{
    const b=e.target.closest("[data-pillar]");
    if(!b||!curCfg)return;
    const k=b.dataset.pillar;
    const next=!(curCfg.pillars&&curCfg.pillars[k]);
    vib(8);
    postCfg({{pillars:{{[k]:next}}}});
  }});

  sWidth.addEventListener("input",()=>{{vWidth.textContent=sWidth.value+"%";scheduleAppearancePatch({{widthPct:Number(sWidth.value)}});}});
  sKeyH.addEventListener("input",()=>{{vKeyH.textContent=sKeyH.value+"px";scheduleAppearancePatch({{keyHeightPx:Number(sKeyH.value)}});}});
  sBgOp.addEventListener("input",()=>{{vBgOp.textContent=sBgOp.value+"%";scheduleAppearancePatch({{bgOpacity:Number(sBgOp.value)/100}});}});
  sKeyOp.addEventListener("input",()=>{{vKeyOp.textContent=sKeyOp.value+"%";scheduleAppearancePatch({{keyOpacity:Number(sKeyOp.value)/100}});}});

  setInterval(()=>enqueue({{op:"ping"}}),20000);
  window.addEventListener("pagehide",()=>{{
    try{{navigator.sendBeacon(BYE_URL,"{{}}");}}catch(_e){{}}
  }});

  applyModeUI();
  applyNavUI();
}})();
</script>
"##,
        tok = token,
        ph_live = ph_live,
        ph_draft = ph_draft,
    )
}
