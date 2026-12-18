import type { ReactNode } from 'react'
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'
import type { ThemeColors } from '../theme/tokens'

type Block = { kind: 'text'; text: string } | { kind: 'code'; lang: string; text: string }

function parseBlocks(source: string): Block[] {
  const blocks: Block[] = []
  const pattern = /```([^\n`]*)\n?([\s\S]*?)```/gu
  let last = 0
  let match: RegExpExecArray | null = pattern.exec(source)
  while (match !== null) {
    if (match.index > last) blocks.push({ kind: 'text', text: source.slice(last, match.index) })
    blocks.push({ kind: 'code', lang: (match[1] ?? '').trim(), text: (match[2] ?? '').replace(/\n$/u, '') })
    last = match.index + match[0].length
    match = pattern.exec(source)
  }
  if (last < source.length) blocks.push({ kind: 'text', text: source.slice(last) })
  return blocks
}

function inlineSpans(text: string, theme: ThemeColors): ReactNode[] {
  const parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|https?:\/\/[^\s)]+)/gu)
  return parts.map((part, index) => {
    if (part === '') return null
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <Text
          key={index}
          style={[styles.inlineCode, { color: theme.text, backgroundColor: theme.raised }]}
        >
          {part.slice(1, -1)}
        </Text>
      )
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <Text key={index} style={styles.bold}>
          {part.slice(2, -2)}
        </Text>
      )
    }
    if (part.startsWith('http://') || part.startsWith('https://')) {
      return (
        <Text
          key={index}
          style={[styles.link, { color: theme.blue }]}
          onPress={() => {
            void Linking.openURL(part).catch(() => undefined)
          }}
        >
          {part}
        </Text>
      )
    }
    return <Text key={index}>{part}</Text>
  })
}

/** Lightweight chat Markdown: paragraphs, inline code/bold/links and fenced code. */
export function ChatMarkdown({ text }: { text: string }) {
  const theme = useTheme()
  const blocks = parseBlocks(text)
  return (
    <View style={styles.root}>
      {blocks.map((block, index) => {
        if (block.kind === 'code') {
          return (
            <View
              key={index}
              style={[styles.codeBlock, { backgroundColor: theme.termBg, borderColor: theme.termLine }]}
            >
              {block.lang !== '' ? (
                <Text style={[styles.codeLang, { color: theme.termMuted }]}>{block.lang}</Text>
              ) : null}
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <Text selectable style={[styles.codeText, { color: theme.termText }]}>
                  {block.text}
                </Text>
              </ScrollView>
            </View>
          )
        }
        const paragraphs = block.text.split(/\n{2,}/u).map((entry) => entry.trim()).filter((entry) => entry !== '')
        return paragraphs.map((paragraph, paragraphIndex) => (
          <Text
            key={`${String(index)}:${String(paragraphIndex)}`}
            selectable
            style={[styles.body, { color: theme.text }]}
          >
            {inlineSpans(paragraph, theme)}
          </Text>
        ))
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  root: {
    gap: 10,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
  },
  bold: {
    fontWeight: '600',
  },
  inlineCode: {
    fontFamily: 'monospace',
    fontSize: 13.5,
  },
  link: {
    textDecorationLine: 'underline',
  },
  codeBlock: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  codeLang: {
    fontSize: 10.5,
    fontFamily: 'monospace',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  codeText: {
    fontFamily: 'monospace',
    fontSize: 12.5,
    lineHeight: 19,
  },
})
