#!/usr/bin/env node
/**
 * Assemble the final Chat UI verification video from the real-Electron
 * recording:
 * - trims the off-camera seed setup before the first UI action,
 * - burns Chinese subtitles (concept IDs + action/result) generated from the
 *   recording timeline using libass (simhei/msyh font),
 * - encodes H.264 / yuv420p / 1920x1080 / 25fps MP4 with faststart,
 * - writes video timestamps back into timeline.json plus ffprobe evidence.
 *
 * Reproduce: node verification/group-chat/encode.mjs
 * (requires ffmpeg with libx264 + subtitles filter; set FFMPEG_BIN / FFPROBE_BIN
 * or use the static build location documented in report.md)
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findFfmpeg, findFfprobe } from './harness.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const RAW_DIR = join(HERE, 'raw')
const TIMELINE_IN = join(RAW_DIR, 'timeline.json')
const RAW_VIDEO = join(RAW_DIR, 'group-chat.webm')
const ASS_PATH = join(RAW_DIR, 'group-chat.ass')
const OUTPUT = join(HERE, 'group-chat.mp4')
const FFPROBE_OUT = join(RAW_DIR, 'ffprobe.json')
const TIMELINE_OUT = join(HERE, 'timeline.json')
const FONTS_DIR = process.env.ICODE_SUBTITLE_FONTS_DIR || join(process.env.HOME ?? '/root', '.local/share/fonts')

const MAX_DURATION = 180
const MIN_DURATION = 60
const TRIM_BEFORE_FIRST_ACTION = 1.0

const ffmpeg = findFfmpeg()
const ffprobe = findFfprobe()
if (!existsSync(RAW_VIDEO)) throw new Error(`Missing raw recording: ${RAW_VIDEO}`)
if (!existsSync(TIMELINE_IN)) throw new Error(`Missing raw timeline: ${TIMELINE_IN}`)
if (!existsSync(FONTS_DIR)) throw new Error(`Subtitle fonts directory not found: ${FONTS_DIR}`)

const rawProbe = JSON.parse(execFileSync(ffprobe, [
  '-v', 'error', '-show_entries', 'format=duration:stream=width,height,codec_name,r_frame_rate',
  '-of', 'json', RAW_VIDEO,
]).toString('utf8'))
const rawDuration = Number(rawProbe.format?.duration ?? 0)
if (!(rawDuration > 0)) throw new Error('Could not read raw recording duration')

const rawTimeline = JSON.parse(readFileSync(TIMELINE_IN, 'utf8'))
const startedAt = rawTimeline.startedAt
const entries = rawTimeline.entries ?? []
if (entries.length === 0) throw new Error('Recording timeline has no entries')

// Calibrate wall timestamps against the real Playwright recording epoch
// (video recording starts around Electron launch, not at process start).
const videoEpochWall = rawTimeline.timing?.launchStartWall
  ?? rawTimeline.timing?.createStartWall
  ?? startedAt

function captionIds(caption) {
  return [...new Set([...String(caption).matchAll(/\b([CI]\d\d)\b/g)].map((match) => match[1]))].sort()
}
for (const [index, entry] of entries.entries()) {
  const inCaption = captionIds(entry.caption)
  const declared = [...new Set(entry.ids ?? [])].sort()
  if (declared.length === 0) {
    if (inCaption.length > 0) {
      throw new Error(`Timeline entry ${index} is unlabelled but caption mentions ${inCaption.join(', ')}`)
    }
    continue
  }
  if (inCaption.join(',') !== declared.join(',')) {
    throw new Error(
      `Timeline entry ${index} caption IDs (${inCaption.join(',')}) do not match ids (${declared.join(',')})`,
    )
  }
}

const firstRel = (entries[0].wall - videoEpochWall) / 1000
const trimStart = Math.max(0, firstRel - TRIM_BEFORE_FIRST_ACTION)
const outputDuration = rawDuration - trimStart
if (outputDuration > MAX_DURATION + 0.05) {
  throw new Error(`Assembled video would be ${outputDuration.toFixed(2)}s (> ${MAX_DURATION}s); trim more setup or shorten beats`)
}
if (outputDuration < MIN_DURATION) {
  throw new Error(`Assembled video would be ${outputDuration.toFixed(2)}s (< ${MIN_DURATION}s)`)
}

function assTime(seconds) {
  const clamped = Math.max(0, seconds)
  const cs = Math.round(clamped * 100)
  const h = Math.floor(cs / 360000)
  const m = Math.floor((cs % 360000) / 6000)
  const s = Math.floor((cs % 6000) / 100)
  const c = cs % 100
  return `${String(h)}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`
}

function escapeAss(text) {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, '\\N')
}

const videoEntries = entries.map((entry, index) => {
  const rawSeconds = (entry.wall - videoEpochWall) / 1000
  const videoSeconds = Math.max(0, rawSeconds - trimStart)
  const nextRaw = index + 1 < entries.length
    ? (entries[index + 1].wall - videoEpochWall) / 1000
    : rawDuration
  const endVideoSeconds = Math.min(outputDuration, Math.max(videoSeconds + 0.2, nextRaw - trimStart))
  return {
    index,
    wall: entry.wall,
    caption: entry.caption,
    ids: entry.ids ?? [],
    rawSeconds: Number(rawSeconds.toFixed(3)),
    videoSeconds: Number(videoSeconds.toFixed(3)),
    endVideoSeconds: Number(endVideoSeconds.toFixed(3)),
  }
})

// Reserve a dedicated subtitle bar below the 1920x1080 app frame so burned-in
// captions never cover the composer, approval receipts or queue dock.
const PAD_HEIGHT = 1140
const assHeader = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: ${PAD_HEIGHT}
WrapStyle: 0
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,Microsoft YaHei,30,&H00FFFFFF,&H000000FF,&H00141414,&H99000000,-1,0,0,0,100,100,0,0,3,1.5,0,2,150,150,18,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`
const dialogues = videoEntries
  .filter((entry) => typeof entry.caption === 'string' && entry.caption.trim() !== '' && entry.endVideoSeconds > entry.videoSeconds + 0.05)
  .map((entry) => {
    return `Dialogue: 0,${assTime(entry.videoSeconds)},${assTime(entry.endVideoSeconds)},Caption,,0,0,0,,${escapeAss(entry.caption)}`
  })
writeFileSync(ASS_PATH, `${assHeader}${dialogues.join('\n')}\n`)

const filter = `pad=1920:${PAD_HEIGHT}:0:0:black,subtitles=${ASS_PATH}:fontsdir=${FONTS_DIR}`
execFileSync(ffmpeg, [
  '-y',
  '-ss', trimStart.toFixed(3),
  '-i', RAW_VIDEO,
  '-vf', filter,
  '-c:v', 'libx264',
  '-preset', 'medium',
  '-crf', '18',
  '-pix_fmt', 'yuv420p',
  '-r', '25',
  '-movflags', '+faststart',
  '-an',
  OUTPUT,
], { stdio: ['ignore', 'inherit', 'inherit'] })

const outProbeText = execFileSync(ffprobe, [
  '-v', 'error',
  '-show_entries', 'format=duration,size,bit_rate:stream=index,codec_name,codec_type,width,height,pix_fmt,r_frame_rate,avg_frame_rate',
  '-of', 'json',
  OUTPUT,
]).toString('utf8')
const outProbe = JSON.parse(outProbeText)
writeFileSync(FFPROBE_OUT, `${JSON.stringify({ raw: rawProbe, output: outProbe, ffmpeg, ffprobe, trimStartSeconds: trimStart }, null, 2)}\n`)
writeFileSync(TIMELINE_OUT, `${JSON.stringify({
  startedAt,
  videoEpochWall,
  videoEpochSource: rawTimeline.timing?.launchStartWall === undefined ? 'startedAt' : 'harness.launchStartWall',
  rawDurationSeconds: rawDuration,
  trimStartSeconds: Number(trimStart.toFixed(3)),
  outputDurationSeconds: Number(Number(outProbe.format?.duration ?? 0).toFixed(3)),
  video: 'group-chat.mp4',
  entries: videoEntries,
}, null, 2)}\n`)

console.log(`Trimmed ${trimStart.toFixed(2)}s of setup; output ${outProbe.format?.duration ?? '?'}s`)
console.log(`Wrote ${OUTPUT}`)
console.log(`Wrote ${TIMELINE_OUT}`)
console.log(`Wrote ${ASS_PATH}`)
console.log(outProbeText)
