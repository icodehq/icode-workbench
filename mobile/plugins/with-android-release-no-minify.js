// Expo SDK 58 enables R8 minification in Android release builds by default.
// Several Expo Modules v2 and third-party libraries still ship incomplete keep
// rules, which makes minified release APKs crash at launch while debug builds
// work. Keep release builds unminified until the keep rules are verified on a
// physical device.
const { withGradleProperties } = require('expo/config-plugins')

const MINIFY_PROPERTY = 'android.enableMinifyInReleaseBuilds'

module.exports = function withAndroidReleaseNoMinify(config) {
  return withGradleProperties(config, (config) => {
    const properties = config.modResults
    const existing = properties.find(
      (item) => item.type === 'property' && item.key === MINIFY_PROPERTY,
    )
    if (existing !== undefined) {
      existing.value = 'false'
    } else {
      properties.push({ type: 'property', key: MINIFY_PROPERTY, value: 'false' })
    }
    return config
  })
}
