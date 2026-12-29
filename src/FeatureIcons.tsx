export function FloatingOskIcon({ active }: { active: boolean }) {
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="1.5" y="2" width="15" height="13.5" rx="2.3" stroke="currentColor" strokeOpacity="0.38" strokeWidth="1.25" />
        <ellipse className="kb-ico-float-shadow" cx="9" cy="13.2" rx="4.2" ry="0.8" fill="currentColor" fillOpacity="0.28" />
        <g className="kb-ico-float-card">
          <rect x="3.8" y="5.1" width="10.4" height="6.2" rx="1.5" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.35" />
          <line x1="7.2" y1="4.1" x2="10.8" y2="4.1" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <circle cx="6.1" cy="7.5" r="0.65" fill="currentColor" />
          <circle cx="9" cy="7.5" r="0.65" fill="currentColor" />
          <circle cx="11.9" cy="7.5" r="0.65" fill="currentColor" />
          <line x1="6.3" y1="9.6" x2="11.7" y2="9.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </g>
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="1.5" y="2" width="15" height="13.5" rx="2.3" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.25" />
      <rect x="2.2" y="10.4" width="13.6" height="4.4" rx="1" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.2" />
      <path d="M9 4.6V8.4M9 8.4L7.3 6.8M9 8.4L10.7 6.8" stroke="currentColor" strokeOpacity="0.7" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function SpaceCursorIcon({ active }: { active: boolean }) {
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M2.5 12.2V14.2C2.5 14.75 2.95 15.2 3.5 15.2H14.5C15.05 15.2 15.5 14.75 15.5 14.2V12.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        <path d="M3.6 7.4L2.1 8.8L3.6 10.2M14.4 7.4L15.9 8.8L14.4 10.2" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" />
        <g className="kb-ico-caret">
          <line x1="9" y1="3.4" x2="9" y2="11.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <line x1="7.3" y1="3.4" x2="10.7" y2="3.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <line x1="7.3" y1="11.4" x2="10.7" y2="11.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </g>
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M2.5 12.2V14.2C2.5 14.75 2.95 15.2 3.5 15.2H14.5C15.05 15.2 15.5 14.75 15.5 14.2V12.2" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.25" strokeLinecap="round" />
      <line x1="9" y1="4" x2="9" y2="11" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.35" strokeLinecap="round" />
      <line x1="3.5" y1="14.5" x2="14.5" y2="3.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

export function VoiceWaveIcon({ active }: { active: boolean }) {
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="6.8" y="2.3" width="4.4" height="7.6" rx="2.2" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.35" />
        <path d="M4.6 8.2C4.6 10.63 6.57 12.6 9 12.6C11.43 12.6 13.4 10.63 13.4 8.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        <line x1="9" y1="12.6" x2="9" y2="15.3" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        <path className="kb-ico-wave-l" d="M2.5 5.4C1.6 6.8 1.6 9.2 2.5 10.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        <path className="kb-ico-wave-r" d="M15.5 5.4C16.4 6.8 16.4 9.2 15.5 10.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="6.8" y="2.3" width="4.4" height="7.6" rx="2.2" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.25" />
      <path d="M4.6 8.2C4.6 10.63 6.57 12.6 9 12.6C11.43 12.6 13.4 10.63 13.4 8.2" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.25" strokeLinecap="round" />
      <line x1="9" y1="12.6" x2="9" y2="15.3" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.25" strokeLinecap="round" />
      <line x1="3" y1="14.8" x2="15" y2="3.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function SwipeTrailIcon({ active }: { active: boolean }) {
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <circle cx="3.3" cy="13.2" r="1.25" fill="currentColor" fillOpacity="0.45" />
        <circle cx="8.8" cy="5.2" r="1.15" fill="currentColor" fillOpacity="0.45" />
        <path d="M3.3 13.2C5.2 4.2 8.2 3.8 9.4 8.8C10.5 13.4 13.1 13.2 14.7 4.8" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.35" strokeLinecap="round" />
        <path className="kb-ico-trail-flow" d="M3.3 13.2C5.2 4.2 8.2 3.8 9.4 8.8C10.5 13.4 13.1 13.2 14.7 4.8" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
        <circle className="kb-ico-trail-tip" cx="14.7" cy="4.8" r="1.75" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <circle cx="3.3" cy="13.2" r="1.2" fill="currentColor" fillOpacity="0.4" />
      <circle cx="14.7" cy="4.8" r="1.2" fill="currentColor" fillOpacity="0.4" />
      <path d="M3.3 13.2C5.2 4.2 8.2 3.8 9.4 8.8C10.5 13.4 13.1 13.2 14.7 4.8" stroke="currentColor" strokeOpacity="0.42" strokeWidth="1.25" strokeDasharray="2.2 2.4" strokeLinecap="round" />
      <line x1="3.5" y1="3.5" x2="14.5" y2="14.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

export function LexiconSparkIcon({ active }: { active: boolean }) {
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M2.2 4.6C2.2 3.9 2.8 3.4 3.5 3.5L8.4 4.2C8.75 4.25 9 4.55 9 4.9V14.4L3.2 13.5C2.6 13.4 2.2 12.9 2.2 12.3V4.6Z" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        <path d="M15.8 4.6C15.8 3.9 15.2 3.4 14.5 3.5L9.6 4.2C9.25 4.25 9 4.55 9 4.9V14.4L14.8 13.5C15.4 13.4 15.8 12.9 15.8 12.3V4.6Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        <path className="kb-ico-sparkle" d="M14.3 1.3L14.85 2.75L16.3 3.3L14.85 3.85L14.3 5.3L13.75 3.85L12.3 3.3L13.75 2.75L14.3 1.3Z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="4" y="2.6" width="10" height="12.8" rx="1.8" stroke="currentColor" strokeOpacity="0.68" strokeWidth="1.3" />
      <line x1="6.7" y1="2.8" x2="6.7" y2="15.2" stroke="currentColor" strokeOpacity="0.5" strokeWidth="1.15" />
      <line x1="8.8" y1="6.3" x2="11.8" y2="6.3" stroke="currentColor" strokeOpacity="0.5" strokeWidth="1.15" strokeLinecap="round" />
    </svg>
  );
}

export function TouchGlideIcon({ active }: { active: boolean }) {
  return (
    <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      {active && <circle className="kb-ico-wave-l" cx="9" cy="5" r="3.2" stroke="currentColor" strokeOpacity="0.5" strokeWidth="1.1" />}
      <circle cx="9" cy="5" r="1.5" fill="currentColor" fillOpacity={active ? "0.95" : "0.45"} />
      <path d="M9 6.6V13.8M9 9.5L11.6 10.6C12.3 10.9 12.7 11.6 12.5 12.4L12 14.8H6.5L5.7 11.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      {!active && <line x1="3.5" y1="14.5" x2="14.5" y2="3.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />}
    </svg>
  );
}

export function DualPadIcon({ active }: { active: boolean }) {
  return (
    <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="1.8" y="4.2" width="6" height="9.6" rx="1.6" fill="currentColor" fillOpacity={active ? "0.18" : "0.05"} stroke="currentColor" strokeWidth="1.25" />
      <rect x="10.2" y="4.2" width="6" height="9.6" rx="1.6" fill="currentColor" fillOpacity={active ? "0.18" : "0.05"} stroke="currentColor" strokeWidth="1.25" />
      {active ? (
        <path className="kb-ico-caret" d="M4.8 9.2C6.8 6.8 11.2 6.8 13.2 9.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      ) : (
        <line x1="3.5" y1="14.5" x2="14.5" y2="3.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      )}
    </svg>
  );
}

export function TrailGlowIcon({ active }: { active: boolean }) {
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="2.2" y="8.8" width="6.2" height="6.2" rx="1.6" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.3" />
        <path d="M5.3 11.6C7.6 6.2 10.6 4.8 13.8 4.6" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1.3" strokeLinecap="round" />
        <path className="kb-ico-trail-flow" d="M5.3 11.6C7.6 6.2 10.6 4.8 13.8 4.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <path className="kb-ico-sparkle" d="M14.2 1.8L14.75 3.25L16.2 3.8L14.75 4.35L14.2 5.8L13.65 4.35L12.2 3.8L13.65 3.25L14.2 1.8Z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2.2" y="8.8" width="6.2" height="6.2" rx="1.6" stroke="currentColor" strokeOpacity="0.5" strokeWidth="1.2" />
      <path d="M5.3 11.6C7.6 6.2 10.6 4.8 13.8 4.6" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.2" strokeDasharray="2 2.2" strokeLinecap="round" />
      <line x1="3.4" y1="3.4" x2="14.6" y2="14.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

export function NeuralEncoderIcon({ active }: { active: boolean }) {
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M5.2 5.6L7.9 8.1M5.2 12.4L7.9 9.9M10.5 8.1L13 6.2M10.5 9.9L13 11.8" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.2" strokeLinecap="round" />
        <path className="kb-ico-trail-flow" d="M4 5.2L9.2 9L14.2 6M4 12.8L9.2 9L14.2 12" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="3.8" cy="5.1" r="1.45" fill="currentColor" />
        <circle cx="3.8" cy="12.9" r="1.45" fill="currentColor" />
        <circle className="kb-ico-sparkle" cx="9.2" cy="9" r="2.05" fill="currentColor" />
        <circle cx="14.3" cy="5.9" r="1.45" fill="currentColor" />
        <circle cx="14.3" cy="12.1" r="1.45" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M5.1 5.7L7.9 8.1M5.1 12.3L7.9 9.9M10.5 8.1L13.1 6.3M10.5 9.9L13.1 11.7" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.15" strokeLinecap="round" />
      <circle cx="3.8" cy="5.1" r="1.35" stroke="currentColor" strokeOpacity="0.68" strokeWidth="1.2" />
      <circle cx="3.8" cy="12.9" r="1.35" stroke="currentColor" strokeOpacity="0.68" strokeWidth="1.2" />
      <circle cx="9.2" cy="9" r="1.75" stroke="currentColor" strokeOpacity="0.75" strokeWidth="1.25" />
      <circle cx="14.3" cy="5.9" r="1.35" stroke="currentColor" strokeOpacity="0.68" strokeWidth="1.2" />
      <circle cx="14.3" cy="12.1" r="1.35" stroke="currentColor" strokeOpacity="0.68" strokeWidth="1.2" />
    </svg>
  );
}

export function EnglishLexiconIcon({ active }: { active: boolean }) {
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="2" y="2.6" width="14" height="12.8" rx="2.5" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.3" />
        <path d="M5.1 10.6V5.8H8M5.1 8.1H7.5M5.1 10.6H8.1M10 10.6V5.8L12.9 10.6V5.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        <path className="kb-ico-trail-flow" d="M4.6 13C7.2 12 10.8 13.9 13.4 12.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2" y="2.6" width="14" height="12.8" rx="2.5" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1.25" />
      <path d="M5.1 11.2V6.4H8M5.1 8.7H7.5M5.1 11.2H8.1M10 11.2V6.4L12.9 11.2V6.4" stroke="currentColor" strokeOpacity="0.72" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function RimeCoreBootstrapIcon({ active }: { active: boolean }) {
  return (
    <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M2.5 5.2C2.5 4.4 3.1 3.8 3.9 3.9L8.4 4.5C8.75 4.55 9 4.85 9 5.2V14.5L3.5 13.7C2.9 13.6 2.5 13.1 2.5 12.5V5.2Z" fill="currentColor" fillOpacity={active ? "0.18" : "0.06"} stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
      <path d="M15.5 5.2C15.5 4.4 14.9 3.8 14.1 3.9L9.6 4.5C9.25 4.55 9 4.85 9 5.2V14.5L14.5 13.7C15.1 13.6 15.5 13.1 15.5 12.5V5.2Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
      <g className={active ? "kb-ico-float-card" : undefined}>
        <path d="M9 1.8V6.6M9 6.6L7.2 4.9M9 6.6L10.8 4.9" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      {active && <circle className="kb-ico-sparkle" cx="14.4" cy="2.6" r="1.15" fill="currentColor" />}
    </svg>
  );
}

export function RimeSchemaIcon({ repoId, active }: { repoId: string; active: boolean }) {
  if (repoId === "rime-ice") {
    return (
      <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <line x1="9" y1="2" x2="9" y2="16" stroke="currentColor" strokeOpacity={active ? "0.9" : "0.62"} strokeWidth="1.3" strokeLinecap="round" />
        <line x1="3" y1="5.5" x2="15" y2="12.5" stroke="currentColor" strokeOpacity={active ? "0.9" : "0.62"} strokeWidth="1.3" strokeLinecap="round" />
        <line x1="15" y1="5.5" x2="3" y2="12.5" stroke="currentColor" strokeOpacity={active ? "0.9" : "0.62"} strokeWidth="1.3" strokeLinecap="round" />
        <path d="M7.4 3.4L9 4.8L10.6 3.4M7.4 14.6L9 13.2L10.6 14.6" stroke="currentColor" strokeOpacity={active ? "0.85" : "0.52"} strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" />
        <circle className={active ? "kb-ico-sparkle" : undefined} cx="9" cy="9" r={active ? "2.1" : "1.6"} fill="currentColor" fillOpacity={active ? "0.95" : "0.35"} />
      </svg>
    );
  }
  if (repoId === "rime-wanxiang") {
    return (
      <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <circle cx="9" cy="9" r="6.4" stroke="currentColor" strokeOpacity={active ? "0.48" : "0.45"} strokeWidth="1.2" />
        <g className={active ? "kb-ico-float-card" : undefined}>
          <path d="M9 2.4L10.9 7.1L15.6 9L10.9 10.9L9 15.6L7.1 10.9L2.4 9L7.1 7.1L9 2.4Z" fill="currentColor" fillOpacity={active ? "0.22" : "0.06"} stroke="currentColor" strokeOpacity={active ? "0.95" : "0.68"} strokeWidth="1.25" strokeLinejoin="round" />
        </g>
        <circle className={active ? "kb-ico-sparkle" : undefined} cx="9" cy="9" r="1.35" fill="currentColor" fillOpacity={active ? "1" : "0.5"} />
      </svg>
    );
  }
  if (repoId === "rime-frost") {
    return (
      <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M2 14.3L6.4 6.2L10.6 14.3H2Z" fill="currentColor" fillOpacity={active ? "0.14" : "0.05"} stroke="currentColor" strokeOpacity={active ? "0.8" : "0.58"} strokeWidth="1.25" strokeLinejoin="round" />
        <path d="M6.6 14.3L11.6 4L16 14.3H6.6Z" fill="currentColor" fillOpacity={active ? "0.24" : "0.08"} stroke="currentColor" strokeOpacity={active ? "0.96" : "0.68"} strokeWidth="1.3" strokeLinejoin="round" />
        <path className={active ? "kb-ico-sparkle" : undefined} d="M5.2 2.1L5.65 3.25L6.8 3.7L5.65 4.15L5.2 5.3L4.75 4.15L3.6 3.7L4.75 3.25L5.2 2.1Z" fill="currentColor" fillOpacity={active ? "1" : "0.48"} />
      </svg>
    );
  }
  return <LexiconSparkIcon active={active} />;
}

export function MoegirlAddonIcon({ active, repoId }: { active: boolean; repoId?: string }) {
  if (repoId === "sogou-popular-current") {
    return (
      <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M9.6 2.2C9.8 4.4 8.3 5.6 7.5 6.8C6.6 8.1 7.1 9.6 8.4 10.1C7.9 9.1 8.4 7.9 9.5 7.2C11.5 8.6 12.6 10.8 11.8 13.1C11.1 14.9 9.3 15.8 7.4 15.6C5.1 15.3 3.5 13.4 3.7 11.1C3.9 8.7 5.7 6.7 7.4 4.8C8.3 3.8 9.1 3.1 9.6 2.2Z" fill="currentColor" fillOpacity={active ? "0.2" : "0.06"} stroke="currentColor" strokeOpacity={active ? "0.95" : "0.66"} strokeWidth="1.25" strokeLinejoin="round" />
        <path className={active ? "kb-ico-sparkle" : undefined} d="M14.2 2.2L14.7 3.5L16 4L14.7 4.5L14.2 5.8L13.7 4.5L12.4 4L13.7 3.5L14.2 2.2Z" fill="currentColor" fillOpacity={active ? "1" : "0.48"} />
      </svg>
    );
  }
  if (repoId === "deck-tech-gaming") {
    return (
      <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="4.2" y="4.2" width="9.6" height="9.6" rx="2.1" fill="currentColor" fillOpacity={active ? "0.18" : "0.05"} stroke="currentColor" strokeOpacity={active ? "0.95" : "0.66"} strokeWidth="1.25" />
        <rect x="6.7" y="6.7" width="4.6" height="4.6" rx="0.9" fill="currentColor" fillOpacity={active ? "0.88" : "0.45"} />
        <path d="M6.8 2.2V4.2M11.2 2.2V4.2M6.8 13.8V15.8M11.2 13.8V15.8M2.2 6.8H4.2M2.2 11.2H4.2M13.8 6.8H15.8M13.8 11.2H15.8" stroke="currentColor" strokeOpacity={active ? "0.9" : "0.58"} strokeWidth="1.2" strokeLinecap="round" />
      </svg>
    );
  }
  if (repoId === "steam-local-library") {
    return (
      <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="2.5" y="3.2" width="3.4" height="11.6" rx="1" fill="currentColor" fillOpacity={active ? "0.2" : "0.06"} stroke="currentColor" strokeOpacity={active ? "0.92" : "0.64"} strokeWidth="1.2" />
        <rect x="7.1" y="3.2" width="3.4" height="11.6" rx="1" fill="currentColor" fillOpacity={active ? "0.14" : "0.04"} stroke="currentColor" strokeOpacity={active ? "0.88" : "0.6"} strokeWidth="1.2" />
        <path d="M11.8 4.1L14.9 3.5L16.1 14.3L13 14.9L11.8 4.1Z" fill="currentColor" fillOpacity={active ? "0.22" : "0.06"} stroke="currentColor" strokeOpacity={active ? "0.95" : "0.66"} strokeWidth="1.2" strokeLinejoin="round" />
      </svg>
    );
  }
  if (repoId === "zhwiki-web-slang") {
    return (
      <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M3.2 4.2H14.8C15.6 4.2 16.2 4.8 16.2 5.6V11.2C16.2 12 15.6 12.6 14.8 12.6H7.6L4.3 15.1V12.6H3.2C2.4 12.6 1.8 12 1.8 11.2V5.6C1.8 4.8 2.4 4.2 3.2 4.2Z" fill="currentColor" fillOpacity={active ? "0.18" : "0.05"} stroke="currentColor" strokeOpacity={active ? "0.94" : "0.66"} strokeWidth="1.25" strokeLinejoin="round" />
        <path d="M5.6 8.4H12.4M7.4 6.6L6.6 10.2M11.4 6.6L10.6 10.2" stroke="currentColor" strokeOpacity={active ? "0.95" : "0.64"} strokeWidth="1.15" strokeLinecap="round" />
      </svg>
    );
  }
  if (repoId === "zhwiktionary") {
    return (
      <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <circle cx="9" cy="9" r="6.5" fill="currentColor" fillOpacity={active ? "0.16" : "0.05"} stroke="currentColor" strokeOpacity={active ? "0.94" : "0.65"} strokeWidth="1.25" />
        <ellipse cx="9" cy="9" rx="2.9" ry="6.5" stroke="currentColor" strokeOpacity={active ? "0.85" : "0.55"} strokeWidth="1.15" />
        <path d="M2.8 9H15.2" stroke="currentColor" strokeOpacity={active ? "0.85" : "0.55"} strokeWidth="1.15" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M4.3 7.2H11.9C13.3 7.2 14.4 8.3 14.6 9.7L15 12.6C15.15 13.7 14.3 14.7 13.2 14.7C12.5 14.7 11.9 14.3 11.5 13.7L10.8 12.7H5.4L4.7 13.7C4.3 14.3 3.7 14.7 3 14.7C1.9 14.7 1.05 13.7 1.2 12.6L1.6 9.7C1.8 8.3 2.9 7.2 4.3 7.2Z" fill="currentColor" fillOpacity={active ? "0.18" : "0.05"} stroke="currentColor" strokeOpacity={active ? "0.95" : "0.66"} strokeWidth="1.25" strokeLinejoin="round" />
      <path d="M4.7 9.2V11.2M3.7 10.2H5.7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="11.2" cy="9.7" r="0.7" fill="currentColor" />
      <circle cx="12.6" cy="10.8" r="0.7" fill="currentColor" />
      <path className={active ? "kb-ico-sparkle" : undefined} d="M14.1 1.5L14.7 3.05L16.25 3.65L14.7 4.25L14.1 5.8L13.5 4.25L11.95 3.65L13.5 3.05L14.1 1.5Z" fill="currentColor" fillOpacity={active ? "1" : "0.5"} />
    </svg>
  );
}

export function CustomPhraseIcon({ active }: { active: boolean }) {
  return (
    <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2.3" y="2.8" width="13.4" height="12.4" rx="2.5" fill="currentColor" fillOpacity={active ? "0.15" : "0.04"} stroke="currentColor" strokeOpacity={active ? "0.9" : "0.58"} strokeWidth="1.25" />
      <path className={active ? "kb-ico-sparkle" : undefined} d="M9.7 4.6L6.7 9.3H9.2L8.3 13.4L11.3 8.7H8.8L9.7 4.6Z" fill="currentColor" fillOpacity={active ? "0.95" : "0.62"} />
    </svg>
  );
}

export function RimeWorkspaceIcon({ active }: { active: boolean }) {
  return (
    <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M9 2.6L15 5.8L9 9L3 5.8L9 2.6Z" fill="currentColor" fillOpacity={active ? "0.2" : "0.06"} stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
      <path d="M3 9.4L9 12.6L15 9.4M3 12.6L9 15.6L15 12.6" stroke="currentColor" strokeOpacity={active ? "0.9" : "0.62"} strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function RimeRuntimeChipIcon({ active }: { active: boolean }) {
  return (
    <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="4.6" y="4.6" width="8.8" height="8.8" rx="1.8" fill="currentColor" fillOpacity={active ? "0.18" : "0.05"} stroke="currentColor" strokeWidth="1.3" />
      <rect x="7.1" y="7.1" width="3.8" height="3.8" rx="0.8" fill="currentColor" fillOpacity={active ? "0.9" : "0.5"} />
      <path d="M7 2.2V4.4M11 2.2V4.4M7 13.6V15.8M11 13.6V15.8M2.2 7H4.4M2.2 11H4.4M13.6 7H15.8M13.6 11H15.8" stroke="currentColor" strokeOpacity={active ? "0.85" : "0.55"} strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

export function OfflineVoiceEngineIcon({ active }: { active: boolean }) {
  return (
    <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="3.8" y="3.8" width="10.4" height="10.4" rx="2.1" fill="currentColor" fillOpacity={active ? "0.16" : "0.05"} stroke="currentColor" strokeOpacity={active ? "0.95" : "0.62"} strokeWidth="1.25" />
      <path d="M6.8 1.9V3.6M11.2 1.9V3.6M6.8 14.4V16.1M11.2 14.4V16.1M1.9 6.8H3.6M1.9 11.2H3.6M14.4 6.8H16.1M14.4 11.2H16.1" stroke="currentColor" strokeOpacity={active ? "0.8" : "0.5"} strokeWidth="1.15" strokeLinecap="round" />
      <line className={active ? "kb-ico-wave-l" : undefined} x1="6.7" y1="7.3" x2="6.7" y2="10.7" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <line className={active ? "kb-ico-wave-r" : undefined} x1="9" y1="5.9" x2="9" y2="12.1" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
      <line className={active ? "kb-ico-wave-l" : undefined} x1="11.3" y1="7.3" x2="11.3" y2="10.7" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}


export function OfflineSelfTestIcon({ active }: { active: boolean }) {
  return (
    <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2.2" y="2.8" width="13.6" height="12.4" rx="2.6" fill="currentColor" fillOpacity={active ? "0.16" : "0.05"} stroke="currentColor" strokeOpacity={active ? "0.95" : "0.62"} strokeWidth="1.25" />
      <path d="M4.5 9.4H6.3L7.5 6.3L9.3 11.7L10.8 8.1L11.8 9.4H13.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="13.6" cy="5.2" r="1.15" fill="currentColor" fillOpacity={active ? "1" : "0.55"} />
    </svg>
  );
}

export function OfflineStageGlyph({ stage }: { stage: string }) {
  if (stage === "01") {
    return (
      <svg width="11" height="11" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path d="M1.5 7H3.6L5.1 3.2L7.4 10.8L9.3 5.2L10.6 7H12.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (stage === "02") {
    return (
      <svg width="11" height="11" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path d="M2.2 4.8V9.2M4.5 3.2V10.8M7.6 10.6L9.8 3.6L12 10.6M8.2 8.6H11.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (stage === "03") {
    return (
      <svg width="11" height="11" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path d="M2.4 10.2V3.8H6M2.4 6.9H5.3M2.4 10.2H6.1M8.2 10.2V3.8L11.6 10.2V3.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (stage === "04") {
    return (
      <svg width="11" height="11" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path d="M7 1.8L11.6 3.5V6.9C11.6 9.6 9.7 11.6 7 12.4C4.3 11.6 2.4 9.6 2.4 6.9V3.5L7 1.8Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
        <path d="M5 7.1L6.4 8.5L9.1 5.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg width="11" height="11" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <circle cx="4.5" cy="6.4" r="1.4" fill="currentColor" />
      <path d="M4.9 7.4C4.9 9 4.2 10 3.2 10.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="9.6" cy="7.4" r="1.6" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}


export function QrCompanionIcon({ active, connected = false }: { active: boolean; connected?: boolean }) {
  if (active && connected) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="3.4" y="1.8" width="8.6" height="14.4" rx="2" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.35" />
        <line x1="6.6" y1="14" x2="8.8" y2="14" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
        <circle className="kb-ico-sparkle" cx="14.3" cy="5.1" r="2.2" fill="currentColor" />
        <path className="kb-ico-wave-r" d="M12.2 9.4C13.7 9.4 14.9 8.2 14.9 6.7" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      </svg>
    );
  }
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="2.2" y="2.2" width="4.8" height="4.8" rx="1.1" stroke="currentColor" strokeWidth="1.35" />
        <rect x="11" y="2.2" width="4.8" height="4.8" rx="1.1" stroke="currentColor" strokeWidth="1.35" />
        <rect x="2.2" y="11" width="4.8" height="4.8" rx="1.1" stroke="currentColor" strokeWidth="1.35" />
        <rect x="11.2" y="11.2" width="2.1" height="2.1" rx="0.5" fill="currentColor" />
        <rect x="13.9" y="13.7" width="2.1" height="2.1" rx="0.5" fill="currentColor" />
        <line className="kb-ico-qr-beam" x1="1.6" y1="9" x2="16.4" y2="9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2.2" y="2.2" width="4.8" height="4.8" rx="1.1" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1.25" />
      <rect x="11" y="2.2" width="4.8" height="4.8" rx="1.1" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1.25" />
      <rect x="2.2" y="11" width="4.8" height="4.8" rx="1.1" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1.25" />
      <rect x="11.3" y="11.3" width="1.9" height="1.9" rx="0.4" fill="currentColor" fillOpacity="0.5" />
      <rect x="13.9" y="13.8" width="1.9" height="1.9" rx="0.4" fill="currentColor" fillOpacity="0.5" />
    </svg>
  );
}


export function ShuangpinKeycapHintsIcon({ active }: { active: boolean }) {
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="2.2" y="2.4" width="13.6" height="13.2" rx="2.6" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.35" />
        <path d="M5.2 9.4L6.8 5.2L8.4 9.4M5.6 8.3H8.0" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="12.7" cy="5.7" r="1.25" fill="currentColor" />
        <line x1="5.0" y1="12.5" x2="13.0" y2="12.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2.2" y="2.4" width="13.6" height="13.2" rx="2.6" stroke="currentColor" strokeOpacity="0.62" strokeWidth="1.25" />
      <path d="M5.2 9.4L6.8 5.2L8.4 9.4M5.6 8.3H8.0" stroke="currentColor" strokeOpacity="0.62" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="12.7" cy="5.7" r="1.15" fill="currentColor" fillOpacity="0.52" />
      <line x1="5.0" y1="12.5" x2="13.0" y2="12.5" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

export function ShuangpinKeymapIcon({ active }: { active: boolean }) {
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <rect x="1.8" y="3.2" width="6.4" height="11.6" rx="1.8" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.35" />
        <rect x="9.8" y="3.2" width="6.4" height="11.6" rx="1.8" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.35" />
        <path d="M3.9 7.2H6.1M5 7.2V11.1" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        <path d="M11.8 11.1V7.1L14.2 11.1V7.1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        <circle className="kb-ico-sparkle" cx="14.7" cy="3.1" r="1.4" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="1.8" y="3.2" width="6.4" height="11.6" rx="1.8" stroke="currentColor" strokeOpacity="0.62" strokeWidth="1.25" />
      <rect x="9.8" y="3.2" width="6.4" height="11.6" rx="1.8" stroke="currentColor" strokeOpacity="0.62" strokeWidth="1.25" />
      <path d="M3.9 7.2H6.1M5 7.2V11.1" stroke="currentColor" strokeOpacity="0.62" strokeWidth="1.25" strokeLinecap="round" />
      <path d="M11.8 11.1V7.1L14.2 11.1V7.1" stroke="currentColor" strokeOpacity="0.62" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function WanxiangGramIcon({ active = false }: { active?: boolean }) {
  if (active) {
    return (
      <svg className="kb-ficon is-on" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path
          d="M4.1 12.6C5.6 7.8 7.4 5.4 9 5.4C10.6 5.4 12.4 7.8 13.9 12.6"
          stroke="currentColor"
          strokeOpacity="0.32"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <path
          className="kb-ico-trail-flow"
          d="M3.8 12.8L9 4.8L14.2 12.8M4.6 12.8H13.4"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="3.8" cy="12.8" r="1.55" fill="currentColor" fillOpacity="0.88" />
        <circle className="kb-ico-sparkle" cx="9" cy="4.6" r="1.95" fill="currentColor" />
        <circle cx="14.2" cy="12.8" r="1.55" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg className="kb-ficon is-off" width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M3.8 12.8L9 4.8L14.2 12.8M4.8 12.8H13.2"
        stroke="currentColor"
        strokeOpacity="0.45"
        strokeWidth="1.2"
        strokeDasharray="2 2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="3.8" cy="12.8" r="1.4" stroke="currentColor" strokeOpacity="0.65" strokeWidth="1.2" />
      <circle cx="9" cy="4.6" r="1.65" stroke="currentColor" strokeOpacity="0.72" strokeWidth="1.25" />
      <circle cx="14.2" cy="12.8" r="1.4" stroke="currentColor" strokeOpacity="0.65" strokeWidth="1.2" />
    </svg>
  );
}
