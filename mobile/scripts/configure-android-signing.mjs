// Injects release signing into the generated Expo prebuild Android project.
//
// Run after `expo prebuild --platform android`. When the four
// ICODE_ANDROID_KEYSTORE_* environment variables are present, the generated
// `android/app/build.gradle` is patched so release builds use that keystore and
// Gradle reads the values from the environment at build time (secrets never
// appear in the file). Without them the template's debug signing stays in
// place, which keeps pull-request builds installable for testing.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const required = [
  'ICODE_ANDROID_KEYSTORE_FILE',
  'ICODE_ANDROID_KEYSTORE_PASSWORD',
  'ICODE_ANDROID_KEY_ALIAS',
  'ICODE_ANDROID_KEY_PASSWORD',
]

const present = required.filter((name) => (process.env[name] ?? '').trim() !== '')
if (present.length === 0) {
  console.log('Android signing: no keystore configured; keeping the template debug signing key.')
  process.exit(0)
}
if (present.length !== required.length) {
  const missing = required.filter((name) => !present.includes(name))
  console.error(`Android signing: missing ${missing.join(', ')} (all four ICODE_ANDROID_KEYSTORE_* values are required).`)
  process.exit(1)
}

const gradlePath = resolve(process.cwd(), 'android/app/build.gradle')
let gradle = readFileSync(gradlePath, 'utf8')

if (gradle.includes('icodeRelease')) {
  console.log('Android signing: icodeRelease signing config is already present.')
  process.exit(0)
}

const signingAnchor = '    signingConfigs {\n'
if (!gradle.includes(signingAnchor)) {
  console.error(`Android signing: could not find the signingConfigs block in ${gradlePath}.`)
  process.exit(1)
}

const releaseSigningConfig = `        icodeRelease {
            storeFile file(System.getenv("ICODE_ANDROID_KEYSTORE_FILE"))
            storePassword System.getenv("ICODE_ANDROID_KEYSTORE_PASSWORD")
            keyAlias System.getenv("ICODE_ANDROID_KEY_ALIAS")
            keyPassword System.getenv("ICODE_ANDROID_KEY_PASSWORD")
        }
`
gradle = gradle.replace(signingAnchor, `${signingAnchor}${releaseSigningConfig}`)

const buildTypesAt = gradle.indexOf('    buildTypes {')
if (buildTypesAt < 0) {
  console.error(`Android signing: could not find the buildTypes block in ${gradlePath}.`)
  process.exit(1)
}
const beforeRelease = gradle.slice(0, buildTypesAt)
const buildTypes = gradle.slice(buildTypesAt)
const releaseAt = buildTypes.indexOf('release {')
if (releaseAt < 0) {
  console.error(`Android signing: could not find the release build type in ${gradlePath}.`)
  process.exit(1)
}
const beforeReleaseBlock = buildTypes.slice(0, releaseAt)
const afterReleaseBlock = buildTypes
  .slice(releaseAt)
  .replace(/signingConfig\s+signingConfigs\.debug/, 'signingConfig signingConfigs.icodeRelease')
if (afterReleaseBlock === buildTypes.slice(releaseAt)) {
  console.error(`Android signing: release build type does not reference signingConfigs.debug in ${gradlePath}.`)
  process.exit(1)
}
gradle = `${beforeRelease}${beforeReleaseBlock}${afterReleaseBlock}`

writeFileSync(gradlePath, gradle)
console.log('Android signing: release builds will use the configured keystore.')
