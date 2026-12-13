import { Bridge } from './bridge'
import { AdapterRegistry } from './adapters/registry'
import { createAdapters } from './adapters'
import { Logger, type LogLevel } from './process/logs'

const BRIDGE_VERSION = '0.1.0'

function logLevel(): LogLevel {
  const value = process.env['ICODE_BRIDGE_LOG_LEVEL']
  return value === 'debug' || value === 'info' || value === 'warn' || value === 'error'
    ? value
    : 'info'
}

const logger = new Logger(logLevel())
const registry = new AdapterRegistry(createAdapters())
const bridge = new Bridge({
  input: process.stdin,
  output: process.stdout,
  registry,
  logger,
  bridgeVersion: BRIDGE_VERSION,
})

let closing = false
async function shutdown(): Promise<void> {
  if (closing) return
  closing = true
  await bridge.close()
  process.exitCode = 0
  // Let the final stdout frame flush before exiting.
  setImmediate(() => process.exit(0))
}

process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
process.stdin.on('end', () => void shutdown())
bridge.onClose(() => void shutdown())

logger.info('icode-bridge starting', {
  protocol: 1,
  adapters: registry.descriptions().map((adapter) => adapter.harness),
})
bridge.start()
