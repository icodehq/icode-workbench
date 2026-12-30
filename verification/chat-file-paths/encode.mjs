#!/usr/bin/env node
/**
 * Trim the off-camera setup from the real-Electron recording, burn Chinese
 * captions from raw/timeline.json, and encode H.264/yuv420p 1920x1080 25fps.
 * Requires ffmpeg with libx264 + subtitles (static build in /tmp/icode-tools by
 * default). Reproduce after record.mjs:
 *   node verification/chat-file-paths/encode.mjs
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { findFfmpeg, findFfprobe } from '../chat-ui/harness.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const RAW_DIR = join(HERE, 'raw')
const TIMELINE_IN = join(RAW_DIR, 'timeline.json')
const RAW_VIDEO = join(RAW_DIR, 'recording.webm')
const ASS_PATH = join(RAW_DIR, 'captions.ass')
const OUTPUT = join(HERE, 'chat-file-paths.mp4')
const FFPROBE_OUT = join(RAW_DIR, 'ffprobe.json')
const FONTS_DIR = process.env.ICODE_SUBTITLE_FONTS_DIR || join(process.env.HOME ?? '/root', '.local/share/fonts')

const MIN_DURATION = 20
const MAX_DURATION = 40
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
const entries = rawTimeline.entries ?? []
if (entries.length === 0) throw new Error('Recording timeline has no entries')

const videoEpochWall = rawTimeline.timing?.launchStartWall
  ?? rawTimeline.timing?.createStartWall
  ?? rawTimeline.startedAt
const firstRel = (entries[0].wall - videoEpochWall) / 1000
const trimStart = Math.max(0, firstRel - TRIM_BEFORE_FIRST_ACTION)
const outputDuration = rawDuration - trimStart
if (outputDuration < MIN_DURATION || outputDuration > MAX_DURATION) {
  throw new Error(`Trimmed recording would be ${outputDuration.toFixed(2)}s; expected ${MIN_DURATION}-${MAX_DURATION}s`)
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
  return String(text)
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
    wall: entry.wall,
    caption: entry.caption,
    rawSeconds: Number(rawSeconds.toFixed(3)),
    videoSeconds: Number(videoSeconds.toFixed(3)),
    endVideoSeconds: Number(endVideoSeconds.toFixed(3)),
  }
})

const assHeader = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,Microsoft YaHei,28,&H00FFFFFF,&H000000FF,&H00141414,&H99000000,-1,0,0,0,100,100,0,0,3,1.5,0,2,90,90,40,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`
const dialogues = videoEntries
  .filter((entry) => entry.endVideoSeconds > entry.videoSeconds + 0.05)
  .map((entry) => `Dialogue: 0,${assTime(entry.videoSeconds)},${assTime(entry.endVideoSeconds)},Caption,,0,0,0,,${escapeAss(entry.caption)}`)
writeFileSync(ASS_PATH, `${assHeader}${dialogues.join('\n')}\n`)

execFileSync(ffmpeg, [
  '-y',
  '-nostats',
  '-loglevel', 'error',
  '-ss', trimStart.toFixed(3),
  '-i', RAW_VIDEO,
  '-vf', `subtitles=${ASS_PATH}:fontsdir=${FONTS_DIR}`,
  '-c:v', 'libx264',
  '-preset', 'medium',
  '-crf', '20',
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
writeFileSync(FFPROBE_OUT, `${JSON.stringify({
  raw: rawProbe,
  output: JSON.parse(outProbeText),
  trimStartSeconds: Number(trimStart.toFixed(3)),
  rawDurationSeconds: Number(rawDuration.toFixed(3)),
}, null, 2)}\n`)
writeFileSync(join(RAW_DIR, 'video-timeline.json'), `${JSON.stringify({
  startedAt: rawTimeline.startedAt,
  videoEpochWall,
  rawDurationSeconds: Number(rawDuration.toFixed(3)),
  trimStartSeconds: Number(trimStart.toFixed(3)),
  outputDurationSeconds: Number(outputDuration.toFixed(3)),
  entries: videoEntries,
}, null, 2)}\n`)
console.log(`Trimmed ${trimStart.toFixed(2)}s of setup; output ${outputDuration.toFixed(2)}s -> ${OUTPUT}`)
console.log(outProbeText)
