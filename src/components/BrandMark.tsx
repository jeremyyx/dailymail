export function BrandMark({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  const isLg = size === 'lg';
  const tileSize = isLg ? 32 : 22;
  const radius = isLg ? 9 : 6;
  const iconSize = isLg ? 18 : 13;

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: isLg ? 10 : 8, userSelect: 'none' }}>
      <span
        aria-hidden="true"
        style={{
          width: tileSize,
          height: tileSize,
          borderRadius: radius,
          background: 'var(--fill-primary)',
          color: 'var(--text-primary-inverse)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          boxShadow: '0 1px 2px rgba(0, 0, 0, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.16)',
        }}
      >
        <svg
          width={iconSize}
          height={iconSize}
          viewBox="0 0 20 20"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <rect
            x="2.25"
            y="4.25"
            width="15.5"
            height="11.5"
            rx="2.4"
            stroke="currentColor"
            strokeWidth="1.75"
          />
          <path
            d="M3.2 5.6L10 10.65L16.8 5.6"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'baseline',
          gap: isLg ? 5 : 4,
          letterSpacing: '-0.025em',
          lineHeight: 1,
        }}
      >
        <span
          style={{
            fontSize: isLg ? 24 : 15,
            fontWeight: 650,
            color: 'var(--text-primary)',
          }}
        >
          Daily
        </span>
        <span
          style={{
            fontSize: isLg ? 24 : 15,
            fontWeight: 450,
            color: 'var(--text-secondary)',
          }}
        >
          Mail
        </span>
      </span>
    </div>
  );
}
