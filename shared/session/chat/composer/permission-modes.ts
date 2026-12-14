import { Shield, ShieldAlert, ShieldCheck, ShieldQuestion, type LucideIcon } from '@shared/ui/icons'

/** Labels are translation keys: the app's catalog maps the English source. */
export const PERMISSION_MODE_LABELS: Record<string, string> = {
  ask: 'Ask every time',
  'accept-edits': 'Accept edits',
  auto: 'Auto',
  'full-access': 'Full access',
}

export const PERMISSION_MODE_DESCRIPTIONS: Record<string, string> = {
  ask: 'Ask before running tools or changing files.',
  'accept-edits': 'Edit files without asking; still ask before running commands.',
  auto: 'Approve routine actions automatically; ask when something looks risky.',
  'full-access': 'Run tools and edit files without asking.',
}

export const PERMISSION_MODE_ICONS: Record<string, LucideIcon> = {
  ask: ShieldQuestion,
  'accept-edits': ShieldCheck,
  auto: Shield,
  'full-access': ShieldAlert,
}

export function permissionModeLabel(mode: string, translate: (key: string) => string): string {
  return translate(PERMISSION_MODE_LABELS[mode] ?? mode)
}
