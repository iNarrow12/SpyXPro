/* The three round quick-action glyphs on the Home tab:
   Join (plus), Create (camera+spark), Start (bolt). Pure SVG, no deps. */

export function JoinTileIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 28 28" aria-hidden="true">
      <rect x="4" y="4" width="20" height="20" rx="6.8" fill="#fff" />
      <path d="M14 8.8v10.4M8.8 14h10.4" stroke="#0e71eb" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

export function CreateTileIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 28 28" aria-hidden="true">
      {/* camera body */}
      <rect x="3" y="11" width="13.4" height="10" rx="3" fill="#fff" />
      {/* lens bump — sits low so the plus never touches it */}
      <path
        d="M17.6 13.6 20.4 12c1.5-.85 2.8-.15 2.8 1.4v4.2c0 1.55-1.3 2.25-2.8 1.4l-2.8-1.6Z"
        fill="#fff"
      />
      {/* plus — top-right corner, symmetric, clear gap from the camera */}
      <path
        d="M23.1 1.9v5.4M20.6 4.6h5"
        stroke="#fff"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function InstantTileIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 28 28" aria-hidden="true">
      <path d="M15.9 3 7.4 15.5h4.9L10.5 25l10.1-13.4h-5.2Z" fill="#fff" />
    </svg>
  );
}
