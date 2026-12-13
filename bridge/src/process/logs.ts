export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const order: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

export class Logger {
  private readonly level: LogLevel
  private readonly secrets = new Set<string>()

  constructor(level: LogLevel = 'info') {
    this.level = level
  }

  addSecret(value: string | undefined): void {
    if (value !== undefined && value.length >= 4) this.secrets.add(value)
  }

  redact(text: string): string {
    let out = text
    for (const secret of this.secrets) out = out.split(secret).join('[redacted]')
    return out
  }

  debug(message: string, fields?: Record<string, unknown>): void {
    this.write('debug', message, fields)
  }

  info(message: string, fields?: Record<string, unknown>): void {
    this.write('info', message, fields)
  }

  warn(message: string, fields?: Record<string, unknown>): void {
    this.write('warn', message, fields)
  }

  error(message: string, fields?: Record<string, unknown>): void {
    this.write('error', message, fields)
  }

  private write(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
    if (order[level] < order[this.level]) return
    const suffix = fields === undefined ? '' : ` ${JSON.stringify(fields)}`
    process.stderr.write(`${new Date().toISOString()} ${level} ${this.redact(message)}${this.redact(suffix)}\n`)
  }
}
