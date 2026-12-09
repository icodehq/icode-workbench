# Translations

The English [README](README.md) is the authoritative source. Translated READMEs are
overviews; when they disagree with English, English wins.

These translations are currently AI-assisted and have not been reviewed by native
speakers. Corrections and native review are welcome.

The application UI uses the same eight languages. The desktop catalogs live in
[`desktop/renderer/src/i18n`](desktop/renderer/src/i18n): `catalog.ts` holds the
new UI strings (zh-CN) and `legacy-catalog.ts` carries the 0.46 catalogs for the
remaining languages. The Web client catalog lives in
[`web/src/i18n/catalog.ts`](web/src/i18n/catalog.ts). Untranslated strings fall
back to English. Application translations are AI-assisted and marked for native
review.

| Language | File | Status | Notes |
| --- | --- | --- | --- |
| English | [README.md](README.md) | Authoritative | — |
| 简体中文 | [README.zh-CN.md](README.zh-CN.md) | Needs native review | AI-assisted overview |
| 日本語 | [README.ja.md](README.ja.md) | Needs native review | AI-assisted overview |
| 한국어 | [README.ko.md](README.ko.md) | Needs native review | AI-assisted overview |
| Español | [README.es.md](README.es.md) | Needs native review | AI-assisted overview |
| Português (BR) | [README.pt-BR.md](README.pt-BR.md) | Needs native review | AI-assisted overview |
| Deutsch | [README.de.md](README.de.md) | Needs native review | AI-assisted overview |
| Français | [README.fr.md](README.fr.md) | Needs native review | AI-assisted overview |

All translations were last synced with the English README at commit
`b97bf81` on 2026-11-27.

## Maintenance

- Update translations at release boundaries, not on every English commit.
- Keep product names, code blocks, commands, URLs, screenshots, and badges unchanged.
- Translate headings, alt text, and status copy.
- Do not add a language without a reviewer willing to keep it current.
- Record the last synced English commit when refreshing a translation.
