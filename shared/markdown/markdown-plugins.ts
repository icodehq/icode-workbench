import type { Options } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import rehypeKatex from 'rehype-katex'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import rehypeSlug from 'rehype-slug'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { markdownSanitizeSchema } from './markdown-sanitize-schema'
import { remarkGitHubCallouts } from './remark-github-callouts'

type PluggableList = NonNullable<Options['remarkPlugins']>

/** GFM + alerts + frontmatter + math. No remark-breaks: GitHub keeps soft newlines. */
export const markdownRemarkPlugins: PluggableList = [
  remarkGfm,
  [remarkFrontmatter, ['yaml', 'toml']],
  remarkGitHubCallouts,
  remarkMath,
]

/**
 * Sanitize author HTML before slug/highlight/math expansion; those plugins
 * produce trusted output that must not be stripped. Mermaid is left as plain
 * text for the renderer to replace with a diagram.
 */
export const markdownRehypePlugins: PluggableList = [
  rehypeRaw,
  [rehypeSanitize, markdownSanitizeSchema],
  rehypeSlug,
  [rehypeKatex, { throwOnError: false, strict: 'ignore', trust: false }],
  [rehypeHighlight, { detect: false, plainText: ['mermaid'] }],
]
