import type { SimIconKind } from "./sim-layouts.ts";

export function SimKeyIcon({ kind, size, langBadge }: { kind: SimIconKind; size: number; langBadge?: string }) {
  if (kind === "smiley") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <circle cx="10" cy="10" r="7.2" stroke="currentColor" strokeWidth="1.5" opacity="0.88" />
        <circle cx="7.4" cy="8.3" r="1.05" fill="currentColor" />
        <circle cx="12.6" cy="8.3" r="1.05" fill="currentColor" />
        <path d="M6.9 11.8C7.6 13.2 8.7 13.9 10 13.9C11.3 13.9 12.4 13.2 13.1 11.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "globe") {
    return (
      <span style={{ position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="7.2" stroke="currentColor" strokeWidth="1.45" opacity="0.9" />
          <ellipse cx="10" cy="10" rx="3.4" ry="7.2" stroke="currentColor" strokeWidth="1.3" opacity="0.82" />
          <path d="M3.2 10H16.8M4.3 6.5H15.7M4.3 13.5H15.7" stroke="currentColor" strokeWidth="1.2" opacity="0.76" />
        </svg>
        {langBadge && (
          <span
            style={{
              position: "absolute",
              right: -4,
              bottom: -3,
              fontSize: "6.5px",
              lineHeight: 1,
              fontWeight: 800,
              padding: "0.5px 1.5px",
              borderRadius: "2.5px",
              background: "rgba(10, 15, 23, 0.86)",
              color: "currentColor",
              opacity: 0.92,
            }}
          >
            {langBadge}
          </span>
        )}
      </span>
    );
  }
  if (kind === "arrow-left") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <path d="M12.5 5.2L7.5 10L12.5 14.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "arrow-right") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <path d="M7.5 5.2L12.5 10L7.5 14.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
      <rect x="2.5" y="3.5" width="15" height="9" rx="1.8" stroke="currentColor" strokeWidth="1.5" opacity="0.88" />
      <rect x="5" y="5.8" width="1.8" height="1.6" rx="0.4" fill="currentColor" />
      <rect x="8" y="5.8" width="1.8" height="1.6" rx="0.4" fill="currentColor" />
      <rect x="11" y="5.8" width="1.8" height="1.6" rx="0.4" fill="currentColor" />
      <rect x="13.8" y="5.8" width="1.5" height="1.6" rx="0.4" fill="currentColor" />
      <rect x="6.2" y="8.9" width="7.6" height="1.5" rx="0.5" fill="currentColor" />
      <path d="M6.8 15L10 17.6L13.2 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

