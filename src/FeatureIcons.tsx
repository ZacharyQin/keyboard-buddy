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

export function NeuralEncoderIcon({ active }: { active: boolean }) {
  return (
    <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <circle cx="4" cy="5.2" r="1.45" fill="currentColor" fillOpacity={active ? "0.9" : "0.45"} />
      <circle cx="4" cy="12.8" r="1.45" fill="currentColor" fillOpacity={active ? "0.9" : "0.45"} />
      <circle className={active ? "kb-ico-sparkle" : undefined} cx="9.2" cy="9" r="1.8" fill="currentColor" />
      <circle cx="14.2" cy="6" r="1.4" fill="currentColor" fillOpacity={active ? "0.9" : "0.45"} />
      <circle cx="14.2" cy="12" r="1.4" fill="currentColor" fillOpacity={active ? "0.9" : "0.45"} />
      <path d="M5.3 5.9L7.8 8M5.3 12.1L7.8 10M10.7 8.2L12.9 6.6M10.7 9.8L12.9 11.4" stroke="currentColor" strokeOpacity={active ? "0.75" : "0.35"} strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

export function EnglishLexiconIcon({ active }: { active: boolean }) {
  return (
    <svg className={`kb-ficon ${active ? "is-on" : "is-off"}`} width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2.2" y="3.2" width="13.6" height="11.6" rx="2.4" fill="currentColor" fillOpacity={active ? "0.16" : "0.04"} stroke="currentColor" strokeWidth="1.3" />
      <path d="M5.2 11.5V6.5H8.1M5.2 8.9H7.6M5.2 11.5H8.2M10.1 11.5V6.5L13.1 11.5V6.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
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
