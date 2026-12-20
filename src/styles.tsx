export const kbStyles = `
.kb-qam, .kb-fullpage { --kb-bg:#0b1018; --kb-surface:rgba(255,255,255,.038); --kb-dark:rgba(6,9,14,.54); --kb-border:rgba(255,255,255,.088); --kb-text:#edf4fb; --kb-muted:#9eb0c2; --kb-mint:#7bdcc5; --kb-cyan:#62d9f5; --kb-gold:#e6d58a; --kb-amber:#f2b179; --kb-coral:#ff6b3b; --kb-violet:#c2a5ff; color:var(--kb-text); }
.kb-qam { background:var(--kb-bg); padding:8px 0 14px; }
.kb-qam .kb-header, .kb-fullpage .kb-header { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:8px 12px; }
.kb-qam .kb-title, .kb-fullpage .kb-title { font-size:16px; font-weight:800; letter-spacing:.01em; }
.kb-qam .kb-subtitle, .kb-fullpage .kb-subtitle { color:var(--kb-muted); font-size:11px; margin-top:2px; }
.kb-qam .kb-card, .kb-fullpage .kb-card { background:var(--kb-surface); border:1px solid var(--kb-border); border-radius:12px; padding:12px; margin:8px 12px; box-shadow:0 8px 22px rgba(0,0,0,.12); }
.kb-qam .kb-card-head, .kb-fullpage .kb-card-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.kb-qam .kb-card-title, .kb-fullpage .kb-card-title { font-size:12px; font-weight:750; }
.kb-qam .kb-muted, .kb-fullpage .kb-muted { color:var(--kb-muted); font-size:10px; line-height:1.45; }
.kb-qam .kb-status-pill, .kb-fullpage .kb-status-pill { display:inline-flex; align-items:center; border:1px solid var(--kb-border); border-radius:999px; padding:3px 7px; font-size:9px; color:var(--kb-muted); background:var(--kb-dark); }
.kb-qam .kb-status-pill.ok, .kb-fullpage .kb-status-pill.ok { color:var(--kb-mint); border-color:rgba(123,220,197,.4); }
.kb-qam .kb-status-pill.warn, .kb-fullpage .kb-status-pill.warn { color:var(--kb-amber); border-color:rgba(242,177,121,.4); }
.kb-qam .kb-kpi-grid, .kb-fullpage .kb-kpi-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; margin-top:10px; }
.kb-qam .kb-kpi, .kb-fullpage .kb-kpi { border:1px solid var(--kb-border); border-radius:9px; padding:9px; background:rgba(6,9,14,.3); min-width:0; }
.kb-qam .kb-kpi-value, .kb-fullpage .kb-kpi-value { font-size:12px; font-weight:700; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.kb-qam .kb-kpi-label, .kb-fullpage .kb-kpi-label { color:var(--kb-muted); font-size:9px; margin-bottom:4px; }
.kb-qam .kb-nav-pills, .kb-fullpage .kb-nav-pills { display:flex; gap:5px; overflow-x:auto; padding:2px 12px 6px; }
.kb-qam .kb-nav-pill, .kb-fullpage .kb-nav-pill { border-radius:999px; padding:5px 8px; border:1px solid var(--kb-border); color:var(--kb-muted); background:var(--kb-surface); font-size:10px; white-space:nowrap; }
.kb-qam .kb-nav-pill.active, .kb-fullpage .kb-nav-pill.active { color:var(--kb-mint); border-color:rgba(123,220,197,.55); background:rgba(123,220,197,.1); }
.kb-qam .kb-locale-switcher, .kb-fullpage .kb-locale-switcher { display:flex; gap:2px; border:1px solid var(--kb-border); border-radius:999px; padding:2px; background:var(--kb-dark); }
.kb-qam .kb-locale-option, .kb-fullpage .kb-locale-option { min-width:30px; min-height:22px; padding:2px 7px; border-radius:999px; font-size:9px; background:transparent; border:0; color:var(--kb-muted); }
.kb-qam .kb-locale-option.active, .kb-fullpage .kb-locale-option.active { color:var(--kb-bg); background:var(--kb-mint); }
.kb-qam .kb-action, .kb-fullpage .kb-action, .kb-qam button, .kb-fullpage button { transition:background .15s,border-color .15s,box-shadow .15s; }
.kb-qam .kb-action.gpfocus, .kb-qam .kb-action:focus-visible, .kb-fullpage .kb-action.gpfocus, .kb-fullpage .kb-action:focus-visible, .kb-qam button.gpfocus, .kb-qam button:focus-visible, .kb-fullpage button.gpfocus, .kb-fullpage button:focus-visible, .kb-qam input.gpfocus, .kb-qam input:focus-visible, .kb-fullpage input.gpfocus, .kb-fullpage input:focus-visible { outline:none; box-shadow:0 0 0 1.5px var(--kb-mint); border-color:var(--kb-mint); }
.kb-qam .kb-action, .kb-fullpage .kb-action { border:1px solid var(--kb-border); background:rgba(255,255,255,.05); border-radius:9px; color:var(--kb-text); padding:7px 10px; }
.kb-qam .kb-progress, .kb-fullpage .kb-progress { height:5px; border-radius:999px; background:rgba(255,255,255,.1); overflow:hidden; margin-top:9px; }
.kb-qam .kb-progress > span, .kb-fullpage .kb-progress > span { display:block; height:100%; background:linear-gradient(90deg,var(--kb-mint),var(--kb-cyan)); }
.kb-fullpage { min-height:100%; background:var(--kb-bg); }
.kb-fullpage .kb-shell { display:grid; grid-template-columns:minmax(132px,12vw) minmax(0,1fr); gap:16px; min-height:calc(100vh - 80px); padding:0 18px; }
.kb-fullpage .kb-rail { padding:10px 0; }
.kb-fullpage .kb-rail-item { width:100%; text-align:left; border:1px solid transparent; background:transparent; border-radius:9px; color:var(--kb-muted); padding:9px 8px; margin-bottom:5px; }
.kb-fullpage .kb-rail-item.active { color:var(--kb-text); border-color:rgba(123,220,197,.42); background:rgba(123,220,197,.1); }
.kb-fullpage .kb-rail-label { display:flex; align-items:center; gap:7px; font-size:10px; }
.kb-fullpage .kb-content { min-width:0; overflow-y:auto; padding:8px 0 30px; }
.kb-fullpage .kb-content > .kb-card { margin-left:0; margin-right:0; }
.kb-fullpage .kb-form-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
.kb-fullpage .kb-field { display:flex; flex-direction:column; gap:4px; margin-top:9px; }
.kb-fullpage .kb-field label { color:var(--kb-muted); font-size:10px; }
.kb-fullpage .kb-field input { box-sizing:border-box; width:100%; min-height:32px; padding:7px 9px; color:var(--kb-text); background:var(--kb-dark); border:1px solid var(--kb-border); border-radius:8px; }
.kb-fullpage .kb-row { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:8px 0; border-bottom:1px solid rgba(255,255,255,.055); }
.kb-fullpage .kb-row:last-child { border-bottom:0; }
.kb-fullpage .kb-list-title { font-size:11px; font-weight:700; }
.kb-fullpage .kb-list-desc { color:var(--kb-muted); font-size:9px; line-height:1.4; }
@media (min-width:1200px) { .kb-fullpage .kb-shell { grid-template-columns:minmax(168px,204px) minmax(0,1fr); } }
`;

export function KeyboardBuddyStyles() {
  return <style data-keyboard-buddy-styles="1">{kbStyles}</style>;
}
