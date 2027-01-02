/**
 * Structural type for the local voice asset plugin. Like the pdf.js plugin it
 * deliberately avoids importing Vite's `Plugin` type from shared/.
 */
export interface VoiceAssetsPlugin {
  name: string
  configResolved?: (config: { root: string }) => void
  configureServer?: (server: {
    config: { root: string }
    middlewares: { use: (handler: (...args: unknown[]) => void) => void }
  }) => void
  writeBundle?: (options: { dir?: string }) => void
}

/** Shared Vite plugin that serves ORT WASM + dev voice models and copies ORT to dist. */
export declare function createVoiceAssetsPlugin(): VoiceAssetsPlugin

/** Models root used by the dev middleware (profile dir + voice-models). */
export declare function voiceModelsRootFromEnv(): string

/** Path to ONNX Runtime's external-WASM browser entry, or null when missing. */
export declare function resolveOrtExternEntry(root: string): string | null
