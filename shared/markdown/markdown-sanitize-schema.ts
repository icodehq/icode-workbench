import { defaultSchema } from 'rehype-sanitize'
import type { Options } from 'rehype-sanitize'
import { GITHUB_CALLOUT_SANITIZE_ATTRIBUTE } from './remark-github-callouts'

/**
 * GitHub-style allowlist. Raw HTML is sanitized before slug/highlight/math
 * expansion, so tags/attributes added by those plugins are trusted output.
 *
 * Footnote traps (verified by markdown-sanitize tests):
 * - mdast-util-to-hast already prefixes generated ids with `user-content-`.
 * - rehype-sanitize's default prefix would double-prefix ids while leaving
 *   hrefs untouched. An empty prefix keeps generated ids and links in sync.
 * - `id`/`name` are removed from the global allowlist so authored HTML cannot
 *   clobber DOM globals; only the generated footnote ids are re-allowed.
 */
const starAttributes = (defaultSchema.attributes?.['*'] ?? []).filter(
  (entry) => entry !== 'id' && entry !== 'name',
)

export const markdownSanitizeSchema: Options = {
  ...defaultSchema,
  clobberPrefix: '',
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    'mark',
    'figure',
    'figcaption',
  ],
  attributes: {
    ...defaultSchema.attributes,
    '*': starAttributes,
    a: [
      ...(defaultSchema.attributes?.a ?? []),
      ['id', /^user-content-fnref-/],
    ],
    blockquote: [
      ...(defaultSchema.attributes?.blockquote ?? []),
      GITHUB_CALLOUT_SANITIZE_ATTRIBUTE,
    ],
    code: [
      ...(defaultSchema.attributes?.code ?? []),
      ['className', /^language-[\w-]+$/, 'math-inline', 'math-display'],
    ],
    h2: [
      ...(defaultSchema.attributes?.h2 ?? []),
      ['id', 'footnote-label'],
    ],
    li: [
      ...(defaultSchema.attributes?.li ?? []),
      ['id', /^user-content-fn-/],
    ],
    span: [
      ...(defaultSchema.attributes?.span ?? []),
      ['className', /^hljs(?:-[\w-]+)?$/, 'math-inline', 'math-display'],
    ],
  },
}
