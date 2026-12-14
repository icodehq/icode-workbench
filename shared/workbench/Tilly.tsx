export function Tilly({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      className={className}
      role="img"
      aria-label="Tilly the iCode turtle"
    >
      <title>Tilly the iCode turtle</title>
      <rect x="0" y="40" width="8" height="10" rx="3" fill="#eef2e8" />
      <rect x="12" y="50" width="9" height="6" rx="3" fill="#8fcbb9" />
      <rect x="30" y="50" width="9" height="6" rx="3" fill="#8fcbb9" />
      <path d="M4 46V36c0-8 10-14 22-14s22 6 22 14v10a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5Z" fill="#eef2e8" />
      <path d="M4 46h44v4a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5Z" fill="#d9e0d4" />
      <rect x="10" y="27" width="27" height="16" rx="5" fill="#26302a" />
      <path d="M15 32L19 35L15 38" fill="none" stroke="#8fcbb9" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="22" y="37" width="8" height="2.5" rx="1.25" fill="#8fcbb9" />
      <rect x="40" y="34" width="8" height="10" rx="3" fill="#8fcbb9" />
      <path d="M42 34a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8v3a8 8 0 0 1-8 8h-2a8 8 0 0 1-8-8Z" fill="#8fcbb9" />
      <rect x="44" y="28" width="7" height="6" rx="2" fill="none" stroke="#161c18" strokeWidth="2.5" />
      <rect x="53" y="28" width="7" height="6" rx="2" fill="none" stroke="#161c18" strokeWidth="2.5" />
      <path d="M51 31H53" stroke="#161c18" strokeWidth="2.5" />
      <rect x="46" y="29" width="3.5" height="4.5" rx="1.75" fill="#161c18" />
      <rect x="55" y="29" width="3.5" height="4.5" rx="1.75" fill="#161c18" />
      <path d="M48 41H54" stroke="#161c18" strokeWidth="1.5" strokeLinecap="round" opacity="0.5" />
    </svg>
  )
}
