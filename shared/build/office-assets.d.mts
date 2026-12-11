/**
 * Structural type for the Office license asset plugin.
 *
 * Like the pdf.js plugin, this intentionally does not import Vite's `Plugin`
 * type: `shared/` has no node_modules, so TypeScript would resolve a different
 * Vite copy there and build a second, incompatible plugin type identity.
 */
export interface OfficeAssetsPlugin {
  name: string
  configResolved?: (config: { root: string }) => void
  writeBundle?: (options: { dir?: string }) => void
}

/** Shared Vite plugin that copies bundled Office renderer licenses to dist. */
export declare function createOfficeAssetsPlugin(): OfficeAssetsPlugin
