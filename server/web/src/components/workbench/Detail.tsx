import type { ReactNode } from 'react'

export function Detail({ label, value, mono = false }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div>
      <dt className="text-[10px] uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className={`mt-1 text-ink ${mono ? 'break-all font-mono text-[12px] leading-relaxed' : 'break-words text-sm'}`}>
        {value}
      </dd>
    </div>
  )
}
