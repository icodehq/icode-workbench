/**
 * Structural type for the pdf.js asset plugin.
 *
 * It intentionally does not import Vite's `Plugin` type: `shared/` has no
 * node_modules, so TypeScript would resolve a different Vite copy there and
 * build a second, incompatible plugin type identity.
 */
export interface PdfjsAssetsPlugin {
  name: string
  configResolved?: (config: { base: string; root: string }) => void
  configureServer?: (server: {
    config: { root: string }
    middlewares: { use: (handler: (...args: unknown[]) => void) => void }
  }) => void
  writeBundle?: (options: { dir?: string }) => void
}

/** Shared Vite plugin that serves and copies pdf.js runtime assets. */
export declare function createPdfjsAssetsPlugin(): PdfjsAssetsPlugin
