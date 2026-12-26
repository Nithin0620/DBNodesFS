export default function BrandLogo({ dark = false }: { dark?: boolean }) {
  const bg = dark ? "#dcfa37" : "#0f0f0f";
  const fg = dark ? "#0f0f0f" : "#ffffff";
  const dot = dark ? "#0f0f0f" : "#dcfa37";
  const text = dark ? "#ffffff" : "#0f0f0f";

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
      <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect width="32" height="32" rx="7" fill={bg} />
        <path
          d="M9 11L16 7L23 11V21L16 25L9 21V11Z"
          stroke={fg}
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <circle cx="16" cy="16" r="3.5" fill={dot} />
        <path
          d="M16 7V12.5M9 21L13 18M23 21L19 18"
          stroke={fg}
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
      <span
        style={{
          fontFamily: "var(--f-display)",
          fontSize: 20,
          fontWeight: 600,
          letterSpacing: "-0.03em",
          color: text,
        }}
      >
        DBNodesFS
      </span>
    </span>
  );
}
