import * as DocumentPicker from 'expo-document-picker'
import { File } from 'expo-file-system'
import * as ImagePicker from 'expo-image-picker'

export interface PickedAttachment {
  name: string
  mime: string
  base64: string
  previewUri?: string
}

function extensionFor(mime: string): string {
  if (mime === 'image/png') return 'png'
  if (mime === 'image/webp') return 'webp'
  if (mime === 'image/heic' || mime === 'image/heif') return 'heic'
  if (mime === 'image/gif') return 'gif'
  return 'jpg'
}

function fromImageAsset(asset: ImagePicker.ImagePickerAsset, fallbackName: string): PickedAttachment {
  if (asset.base64 === null || asset.base64 === undefined || asset.base64 === '') {
    throw new Error('The image could not be read.')
  }
  const mime = asset.mimeType || 'image/jpeg'
  const name = asset.fileName || `${fallbackName}.${extensionFor(mime)}`
  return { name, mime, base64: asset.base64, previewUri: asset.uri }
}

export async function pickImageFromLibrary(): Promise<PickedAttachment | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync()
  if (!permission.granted) throw new Error('Photo access is needed to attach an image.')
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    base64: true,
    quality: 0.7,
  })
  if (result.canceled) return null
  const asset = result.assets[0]
  if (asset === undefined) return null
  return fromImageAsset(asset, 'photo')
}

export async function takePhoto(): Promise<PickedAttachment | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync()
  if (!permission.granted) throw new Error('Camera access is needed to take a photo.')
  const result = await ImagePicker.launchCameraAsync({
    mediaTypes: ['images'],
    base64: true,
    quality: 0.7,
  })
  if (result.canceled) return null
  const asset = result.assets[0]
  if (asset === undefined) return null
  return fromImageAsset(asset, 'photo')
}

export async function pickDocument(): Promise<PickedAttachment | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: '*/*',
    copyToCacheDirectory: true,
    base64: true,
    multiple: false,
  })
  if (result.canceled) return null
  const asset = result.assets[0]
  if (asset === undefined) return null
  let base64 = asset.base64 ?? ''
  if (base64 === '') {
    // expo-document-picker only fills `base64` on web; native returns a cached
    // file URI, so read those bytes through expo-file-system instead.
    try {
      base64 = await new File(asset.uri).base64()
    } catch {
      throw new Error('The file could not be read.')
    }
  }
  if (base64 === '') {
    throw new Error('The file could not be read.')
  }
  let mime = asset.mimeType || 'application/octet-stream'
  let previewUri: string | undefined
  if (base64.startsWith('data:')) {
    // The web picker returns a data URL rather than raw base64.
    const comma = base64.indexOf(',')
    const header = base64.slice(5, comma)
    const headerMime = header.split(';')[0] ?? ''
    if ((mime === 'application/octet-stream' || mime === '') && headerMime !== '') mime = headerMime
    base64 = base64.slice(comma + 1)
    if (mime.startsWith('image/')) previewUri = asset.uri
  }
  return {
    name: asset.name || 'file',
    mime,
    base64,
    ...(previewUri === undefined ? {} : { previewUri }),
  }
}
