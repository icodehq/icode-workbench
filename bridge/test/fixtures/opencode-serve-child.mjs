process.stdout.write('http://127.0.0.1:9\n')

const exitAfter = Number(process.env.OPENCODE_FIXTURE_EXIT_MS)
if (Number.isFinite(exitAfter) && exitAfter > 0) {
  setTimeout(() => process.exit(7), exitAfter)
}

process.on('SIGTERM', () => process.exit(0))
setInterval(() => {}, 1_000)
