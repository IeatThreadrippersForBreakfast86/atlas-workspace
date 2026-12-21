export function AtlasMark({ size = 30 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="atlas-mark"
    >
      <path
        d="M16 5.6 L7 25.4 M16 5.6 L25 25.4 M10.3 18.9 H21.7"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="16" cy="5.6" r="3.1" fill="currentColor" />
      <circle cx="7" cy="25.4" r="3.1" fill="currentColor" />
      <circle cx="25" cy="25.4" r="3.1" fill="currentColor" />
    </svg>
  );
}

export function AtlasLogo({ tag = true }: { tag?: boolean }) {
  return (
    <span className="logo">
      <span className="logo__tile">
        <AtlasMark size={25} />
      </span>
      <span className="logo__word">Atlas</span>
      {tag ? <span className="logo__tag">alpha</span> : null}
    </span>
  );
}
