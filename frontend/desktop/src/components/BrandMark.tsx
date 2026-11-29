/** The PexVeth mark. It is always obsidian + lime in both themes so the brand tile stays constant. */
export function BrandMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1024 1024" aria-hidden="true" focusable="false">
      <rect width="1024" height="1024" rx="224" fill="#0B0B0B" />
      <g fill="none" stroke="#C5F36B" strokeWidth="96" strokeLinecap="round" strokeLinejoin="round">
        <path d="M320 800V224h224a176 176 0 0 1 0 352H320" />
        <path d="M544 704l96 112 96-112" />
      </g>
    </svg>
  );
}
