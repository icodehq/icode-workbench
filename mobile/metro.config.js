const path = require('path')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
const sharedRoot = path.resolve(__dirname, '../shared')

config.watchFolders = [...(config.watchFolders ?? []), sharedRoot]
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.startsWith('@shared/')) {
    return context.resolveRequest(context, path.join(sharedRoot, moduleName.slice('@shared/'.length)), platform)
  }
  return context.resolveRequest(context, moduleName, platform)
}

module.exports = config
