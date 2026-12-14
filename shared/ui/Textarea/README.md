# Textarea

A multiline field. `bordered` draws the standalone Input-like chrome; a
composer card turns it off and owns the border.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `autoSize` | `boolean \| { minRows, maxRows }` | `false` | Grows with content, scrolls after `maxRows` |
| `bordered` | `boolean` | `true` | Standalone border/background |
| `size` | `sm \| md` | `md` | 11px / 13px token text |

All native textarea attributes pass through; `ref` points at the textarea.
Auto-size measures the rendered line-height and padding, then sets an explicit
height between the row bounds.
