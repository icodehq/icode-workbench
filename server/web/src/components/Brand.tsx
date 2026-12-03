export function Brand({ className = '' }: { className?: string }) {
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-brand/15 text-brand">
        <svg
          className="h-3.5 w-3.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m5 7 5 5-5 5" />
          <path d="M12 17h7" />
        </svg>
      </span>
      <span className="min-w-0">
        <span className="block text-[15px] font-semibold leading-none tracking-[-0.015em]">
          <span className="text-brand">i</span>Code
        </span>
        <span className="mt-[3px] block text-[9px] uppercase tracking-[0.14em] text-muted">Workbench</span>
      </span>
    </div>
  )
}
