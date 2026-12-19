// Keep the generated Android manifest free of Google Play Services, Firebase,
// and ML Kit components. Libraries included for iOS (or optional Android
// helpers) sometimes contribute manifest entries even when their runtime code
// is not used on Android.
const { withAndroidManifest } = require('expo/config-plugins')

const BLOCKED_COMPONENT_PREFIXES = [
  'com.google.android.gms.',
  'com.google.firebase.',
  'com.google.mlkit.',
  'com.google.android.datatransport.',
]

// Known manifest entries contributed by dependencies that stay Android-compatible
// without Google services; expo-image-picker adds this optional Google Play
// services metadata service on Android 12 and below.
const KNOWN_REMOVALS = [
  { tag: 'service', name: 'com.google.android.gms.metadata.ModuleDependencies' },
]

module.exports = function withGmsFreeAndroid(config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest
    if (!manifest.$) manifest.$ = {}
    if (!manifest.$['xmlns:tools']) {
      manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools'
    }
    const application = manifest.application ? manifest.application[0] : undefined
    if (application) {
      for (const { tag, name } of KNOWN_REMOVALS) {
        const entries = application[tag] ? application[tag] : []
        if (!entries.some((entry) => entry && entry.$ && entry.$['android:name'] === name)) {
          entries.push({
            $: {
              'android:name': name,
              'tools:node': 'remove',
            },
          })
          application[tag] = entries
        }
      }
      for (const tag of ['service', 'provider', 'activity', 'activity-alias', 'receiver']) {
        const entries = application[tag] ? application[tag] : []
        for (const entry of entries) {
          const name = entry && entry.$ ? entry.$['android:name'] : undefined
          if (typeof name === 'string' &&
            BLOCKED_COMPONENT_PREFIXES.some((prefix) => name.startsWith(prefix))) {
            entry.$['tools:node'] = 'remove'
          }
        }
      }
    }
    return config
  })
}
