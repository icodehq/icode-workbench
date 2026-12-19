// Verify a built Android APK has no Google Play Services, Firebase, or ML Kit
// dependencies. Uses only Node built-ins so it runs on Linux CI and Windows.
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'

const apkPath = process.argv[2]
if (!apkPath) {
  console.error('usage: node scripts/verify-android-gms-free.mjs <path-to.apk>')
  process.exit(2)
}

const FORBIDDEN_STRINGS = [
  'com.google.android.gms',
  'com.google.firebase',
  'com.google.mlkit',
  'com.google.android.datatransport',
  'com.google.android.c2dm',
  'com.google.android.play',
]

const FORBIDDEN_CLASS_PREFIXES = [
  'Lcom/google/android/gms/',
  'Lcom/google/firebase/',
  'Lcom/google/mlkit/',
  'Lcom/google/android/datatransport/',
  'Lcom/google/android/play/',
]

const FORBIDDEN_LIBRARY_PATTERN = /(^|\/)(libbarhopper|libmlkit|libfirebase)/i

function findEndOfCentralDirectory(buffer) {
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65_557); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset
  }
  throw new Error('not a ZIP/APK file: end of central directory not found')
}

function readCentralDirectory(buffer) {
  const eocd = findEndOfCentralDirectory(buffer)
  const entryCount = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  const entries = []
  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('invalid ZIP central directory')
    }
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localHeaderOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function readEntry(buffer, entry) {
  const local = entry.localHeaderOffset
  if (buffer.readUInt32LE(local) !== 0x04034b50) {
    throw new Error(`invalid local header for ${entry.name}`)
  }
  const nameLength = buffer.readUInt16LE(local + 26)
  const extraLength = buffer.readUInt16LE(local + 28)
  const start = local + 30 + nameLength + extraLength
  const data = buffer.subarray(start, start + entry.compressedSize)
  if (entry.method === 0) return data
  if (entry.method === 8) return inflateRawSync(data)
  throw new Error(`unsupported ZIP compression method ${entry.method} for ${entry.name}`)
}

function containsAscii(bytes, needle) {
  return bytes.includes(Buffer.from(needle, 'utf8'))
}

function containsUtf16(bytes, needle) {
  return bytes.includes(Buffer.from(needle, 'utf16le'))
}

function main() {
  const apk = readFileSync(apkPath)
  const entries = readCentralDirectory(apk)
  const failures = []

  for (const entry of entries) {
    if (entry.name.startsWith('lib/') && FORBIDDEN_LIBRARY_PATTERN.test(entry.name)) {
      failures.push(`native library: ${entry.name}`)
    }
  }

  const manifestEntry = entries.find((entry) => entry.name === 'AndroidManifest.xml')
  if (!manifestEntry) {
    failures.push('AndroidManifest.xml missing from APK')
  } else {
    const manifest = readEntry(apk, manifestEntry)
    for (const value of FORBIDDEN_STRINGS) {
      if (containsAscii(manifest, value) || containsUtf16(manifest, value)) {
        failures.push(`manifest contains ${value}`)
      }
    }
  }

  const dexEntries = entries.filter((entry) => /^classes\d*\.dex$/.test(entry.name))
  if (dexEntries.length === 0) failures.push('no classes*.dex entries found')
  for (const entry of dexEntries) {
    const dex = readEntry(apk, entry)
    // Check class descriptors rather than arbitrary strings: AndroidX Activity's
    // system photo-picker fallback contains the intent action
    // "com.google.android.gms.provider.action.PICK_IMAGES", which is a harmless
    // string constant and does not bundle or require Google Play Services.
    for (const prefix of FORBIDDEN_CLASS_PREFIXES) {
      if (containsAscii(dex, prefix)) {
        failures.push(`${entry.name} contains ${prefix}`)
      }
    }
  }

  if (failures.length > 0) {
    console.error(`Android APK is not GMS-free (${apkPath}):`)
    for (const failure of new Set(failures)) console.error(`  - ${failure}`)
    process.exit(1)
  }
  console.log(`Android APK is GMS-free: ${apkPath} (${dexEntries.length} dex, ${entries.length} entries)`)
}

main()
