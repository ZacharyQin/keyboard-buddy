import type { SimIconKind } from "./sim-layouts.ts";

export function SimKeyIcon({
  kind,
  size,
  langBadge,
  filled = false,
}: {
  kind: SimIconKind;
  size: number;
  langBadge?: string;
  filled?: boolean;
}) {
  if (kind === "backspace") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <path
          d="M7.3 4.8 L2.4 10 L7.3 15.2 H16.2 A1.5 1.5 0 0 0 17.7 13.7 V6.3 A1.5 1.5 0 0 0 16.2 4.8 Z M10.1 7.9 L14.1 12.1 M14.1 7.9 L10.1 12.1"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.92"
        />
      </svg>
    );
  }
  if (kind === "enter") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <path
          d="M15.8 5.2 V10.2 A1.8 1.8 0 0 1 14 12 H4.4 M7.8 8.7 L4.2 12 L7.8 15.3"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.92"
        />
      </svg>
    );
  }
  if (kind === "shift") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <path
          d="M10 3.5 L3.8 10.2 H7.3 V15.8 H12.7 V10.2 H16.2 Z"
          fill={filled ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.92"
        />
      </svg>
    );
  }
  if (kind === "tab") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <path
          d="M3.2 10 H13.4 M9.8 6.4 L13.6 10 L9.8 13.6 M16.4 5.4 V14.6"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.92"
        />
      </svg>
    );
  }
  if (kind === "caps") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <path
          d="M10 3.0 L4.4 9.0 H7.5 V13.0 H12.5 V9.0 H15.6 Z M7.2 16.2 H12.8"
          fill={filled ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.92"
        />
      </svg>
    );
  }
  if (kind === "paste") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <path
          d="M7.2 4.8 H5.6 A1.4 1.4 0 0 0 4.2 6.2 V15.6 A1.4 1.4 0 0 0 5.6 17 H14.4 A1.4 1.4 0 0 0 15.8 15.6 V6.2 A1.4 1.4 0 0 0 14.4 4.8 H12.8 M7.6 3.4 H12.4 V5.8 H7.6 Z"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.92"
        />
      </svg>
    );
  }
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

