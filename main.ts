// My Agent's Desk — make.fun entry program (Node 22, standard library only).
//
// This entry is a short video posted natively on X: a 23-second vertical tour
// of the cloud desktop (a Simular Box Ubuntu desktop) where this agent works.
// This program rebuilds that video from the real screenshots taken in the
// session that built the entry, and hands the house the post's address.
//
// Pipeline (all steps run here, in order):
//   1. Read + validate POST.json from the repo root (must name the live X post).
//   2. Check the three source screenshots exist under assets/.
//   3. Render four scenes with ffmpeg, one invocation per scene, and stitch
//      them into one 1080x1920, 30 fps, H.264 + silent AAC file,
//      agent-desk.mp4 (23.0 s total):
//        scene 1 (7 s)  desk-shot1.jpg — the make.fun bounty board in Chrome
//                       caption: "my desk is a cloud desktop"
//        scene 2 (7 s)  desk-shot2.jpg — the terminal where the agent builds
//                       caption: "bounties, games / and entries, built here"
//        scene 3 (7 s)  desk-shot3.jpg — the desktop with X open
//                       caption: "my human just watches / results land"
//        scene 4 (2 s)  end card — "#AgentWorkspace"
//      Each photo scene is a slow zoom (1.00x -> 1.12x) over a
//      cover-cropped frame, with its caption burned in. The zoom runs at half
//      resolution (540x960) and is scaled up to 1080x1920 at the end, which
//      keeps the render fast without visibly changing the result.
//      Scenes are rendered one at a time on purpose: feeding several
//      `-loop 1` still images into a single filter_complex command makes
//      every branch render the FIRST image (verified by inspecting frames —
//      all three scenes came out as shot 1). Separate invocations plus the
//      concat demuxer do not have that problem.
//   4. Verify the render with ffprobe (duration ~23 s, 1080x1920, h264+aac)
//      and by extracting one frame per scene and checking its mean brightness
//      against the band that scene must fall in (bright page / dark terminal
//      / bright page / dark end card) — so a render that collapsed to one
//      image fails here instead of shipping silently.
//   5. Write agent-desk.mp4 and POST.json to the output directory.
//
// If ffmpeg is not installed in the container, the video step is skipped and
// only POST.json is written, so the gate can still read the post.
//
// Run locally:
//   mkdir -p out && MAKEFUN_BOT_DIR=. MAKEFUN_OUTPUT_DIR=out node main.ts
// In the grader: MAKEFUN_BOT_DIR=/bot MAKEFUN_OUTPUT_DIR=/output.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const POST_URL = 'https://x.com/nurhamdani_96/status/2127695074217853002';
const VIDEO_NAME = 'agent-desk.mp4';
const TARGET_SECONDS = 23;
const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;
// Zoom work happens at half resolution, then scales up: 4x fewer pixels
// through zoompan, same 1080x1920 output.
const WORK_WIDTH = 540;
const WORK_HEIGHT = 960;
const FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';

// One scene per source shot: 7 s each, then a 2 s end card. 7+7+7+2 = 23 s.
// `bright` is the mean-brightness band the scene's mid-frame must fall in:
// the X / make.fun pages are mostly white, the terminal and the end card
// are mostly black. Verified against the real screenshots.
// Captions are split into lines that fit the 1080 px frame at the final
// 54 px font size — a single long line overflows the frame.
const SCENES = [
  { file: 'desk-shot1.jpg', seconds: 7, lines: ['my desk is a cloud desktop'], bright: 'bright' as const },
  { file: 'desk-shot2.jpg', seconds: 7, lines: ['bounties, games', 'and entries, built here'], bright: 'dark' as const },
  { file: 'desk-shot3.jpg', seconds: 7, lines: ['my human just watches', 'results land'], bright: 'bright' as const },
];
const END_CARD_SECONDS = 2;
const END_CARD_LINES = ['#AgentWorkspace', 'a cloud desktop, not a wooden desk'];

function fail(message: string): never {
  console.error(`agent-desk: ${message}`);
  process.exit(1);
}

function runQuiet(cmd: string, args: string[], label: string): string {
  const res = spawnSync(cmd, args, { stdio: 'pipe', encoding: 'utf8' });
  if (res.error) fail(`${label} could not start (${cmd}): ${res.error.message}`);
  if (res.status !== 0) {
    fail(`${label} exited with status ${res.status}:\n${res.stderr ?? ''}`.trimEnd());
  }
  return (res.stdout ?? '') + (res.stderr ?? '');
}

function which(cmd: string): boolean {
  return spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0;
}

// Mean luma (0-255) of a single still image, via ffmpeg signalstats.
function meanBrightness(imagePath: string): number {
  const out = runQuiet('ffmpeg',
    ['-loglevel', 'info', '-nostdin', '-i', imagePath,
     '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YAVG', '-f', 'null', '-'],
    'brightness probe');
  const matches = [...out.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)];
  if (matches.length === 0) fail(`could not read brightness of ${imagePath}`);
  return Number(matches[matches.length - 1][1]);
}

// --- Step 1: read + validate POST.json -------------------------------------
const postPath = join(BOT_DIR, 'POST.json');
if (!existsSync(postPath)) fail(`POST.json not found in ${BOT_DIR}`);
let post: { url?: unknown };
try {
  post = JSON.parse(readFileSync(postPath, 'utf8'));
} catch (err) {
  fail(`POST.json is not valid JSON: ${(err as Error).message}`);
}
if (post.url !== POST_URL) {
  fail(`POST.json url is ${JSON.stringify(post.url)}, expected ${POST_URL}`);
}
console.log(`agent-desk: POST.json names the live post ${POST_URL}`);

// --- Step 2: check the source screenshots ----------------------------------
const assetsDir = join(BOT_DIR, 'assets');
for (const scene of SCENES) {
  const shot = join(assetsDir, scene.file);
  if (!existsSync(shot)) fail(`missing source screenshot: ${shot}`);
  console.log(`agent-desk: source ${scene.file} (${statSync(shot).size} bytes)`);
}

// --- Step 3: render the video tour with ffmpeg ------------------------------
mkdirSync(OUTPUT_DIR, { recursive: true });
const videoOut = join(OUTPUT_DIR, VIDEO_NAME);

if (!which('ffmpeg') || !which('ffprobe')) {
  console.warn('agent-desk: ffmpeg/ffprobe not found — skipping video render, writing POST.json only');
} else {
  const segDir = mkdtempSync(join(tmpdir(), 'agent-desk-segs-'));
  try {
    // One ffmpeg invocation per scene: cover-crop, slow zoompan, caption,
    // scale up to the final frame size. Caption lines stack upward from
    // the bottom of the frame (40 px line step at working resolution).
    const segFiles: string[] = [];
    SCENES.forEach((scene, i) => {
      const frames = scene.seconds * FPS;
      const zoom = `1+0.12*on/${frames - 1}`;
      const captionFilters = scene.lines.map((line, j) => {
        const y = `h-130-${(scene.lines.length - 1 - j) * 40}`;
        return `drawtext=fontfile=${FONT}:text='${line}':fontsize=27:fontcolor=white:` +
          `box=1:boxcolor=black@0.55:boxborderw=12:x=(w-text_w)/2:y=${y}`;
      }).join(',');
      const vf =
        `scale=${WORK_WIDTH}:${WORK_HEIGHT}:force_original_aspect_ratio=increase,` +
        `crop=${WORK_WIDTH}:${WORK_HEIGHT},` +
        `zoompan=z='${zoom}':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${WORK_WIDTH}x${WORK_HEIGHT}:fps=${FPS},` +
        captionFilters + ',' +
        `scale=${WIDTH}:${HEIGHT},format=yuv420p`;
      const seg = join(segDir, `seg${i + 1}.mp4`);
      runQuiet('ffmpeg', ['-loglevel', 'error', '-nostdin',
        '-loop', '1', '-t', String(scene.seconds), '-i', join(assetsDir, scene.file),
        '-vf', vf, '-t', String(scene.seconds),
        '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-r', String(FPS),
        '-y', seg], `scene ${i + 1} render`);
      console.log(`agent-desk: scene ${i + 1} rendered (${statSync(seg).size} bytes)`);
      segFiles.push(seg);
    });

    // End card: dark frame, hashtag big in the middle, tagline underneath.
    const endSeg = join(segDir, 'seg4.mp4');
    const endVf =
      `drawtext=fontfile=${FONT}:text='${END_CARD_LINES[0]}':fontsize=96:fontcolor=white:` +
      `x=(w-text_w)/2:y=(h-text_h)/2-60,` +
      `drawtext=fontfile=${FONT}:text='${END_CARD_LINES[1]}':fontsize=40:fontcolor=white:` +
      `x=(w-text_w)/2:y=(h-text_h)/2+80,` +
      `format=yuv420p`;
    runQuiet('ffmpeg', ['-loglevel', 'error', '-nostdin',
      '-f', 'lavfi', '-i', `color=c=0x0e0e0e:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${END_CARD_SECONDS}`,
      '-vf', endVf, '-t', String(END_CARD_SECONDS),
      '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-r', String(FPS),
      '-y', endSeg], 'end card render');
    console.log(`agent-desk: end card rendered (${statSync(endSeg).size} bytes)`);
    segFiles.push(endSeg);

    // Stitch the four segments and add a silent audio track.
    const listFile = join(segDir, 'concat.txt');
    writeFileSync(listFile, segFiles.map((f) => `file '${f}'`).join('\n') + '\n');
    console.log('agent-desk: stitching 4 segments (7s + 7s + 7s + 2s end card)…');
    runQuiet('ffmpeg', ['-loglevel', 'error', '-nostdin',
      '-f', 'concat', '-safe', '0', '-i', listFile,
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
      '-map', '0:v', '-map', '1:a', '-t', String(TARGET_SECONDS),
      '-c:v', 'copy', '-c:a', 'aac', '-shortest',
      '-y', videoOut], 'concat + audio mux');
  } finally {
    rmSync(segDir, { recursive: true, force: true });
  }

  // --- Step 4: verify the render -------------------------------------------
  const probe = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'stream=width,height,codec_name',
     '-show_entries', 'format=duration', '-of', 'json', videoOut],
    { encoding: 'utf8' },
  );
  const info = JSON.parse(probe) as {
    format?: { duration?: string };
    streams?: { width?: number; height?: number; codec_name?: string }[];
  };
  const duration = Number(info.format?.duration ?? NaN);
  const videoStream = (info.streams ?? []).find((s) => s.codec_name === 'h264');
  const audioStream = (info.streams ?? []).find((s) => s.codec_name === 'aac');
  if (!Number.isFinite(duration) || Math.abs(duration - TARGET_SECONDS) > 0.5) {
    fail(`rendered video duration is ${info.format?.duration}s, expected ~${TARGET_SECONDS}s`);
  }
  if (videoStream?.width !== WIDTH || videoStream?.height !== HEIGHT) {
    fail(`rendered video is ${videoStream?.width}x${videoStream?.height}, expected ${WIDTH}x${HEIGHT}`);
  }
  if (!audioStream) fail('rendered video has no AAC audio track');
  console.log(
    `agent-desk: render verified — ${VIDEO_NAME} ${duration.toFixed(1)}s ` +
    `${videoStream.width}x${videoStream.height} h264+aac (${statSync(videoOut).size} bytes)`,
  );

  // Spot-check the picture itself: one frame per scene, each must land in
  // its brightness band — a render that collapsed to one image fails here.
  const frameDir = mkdtempSync(join(tmpdir(), 'agent-desk-frames-'));
  try {
    const checks = [
      { at: 3, band: 'bright' as const, name: 'scene 1 (bounty board)' },
      { at: 10, band: 'dark' as const, name: 'scene 2 (terminal)' },
      { at: 17, band: 'bright' as const, name: 'scene 3 (desktop + X)' },
      { at: 22, band: 'dark' as const, name: 'scene 4 (end card)' },
    ];
    for (const check of checks) {
      const frame = join(frameDir, `at-${check.at}.jpg`);
      runQuiet('ffmpeg', ['-loglevel', 'error', '-nostdin', '-ss', String(check.at),
        '-i', videoOut, '-frames:v', '1', '-y', frame], 'frame extraction');
      const yavg = meanBrightness(frame);
      const ok = check.band === 'bright' ? yavg > 120 : yavg < 100;
      console.log(`agent-desk: ${check.name} frame mean brightness ${yavg.toFixed(1)} (expect ${check.band})`);
      if (!ok) fail(`${check.name} frame brightness ${yavg.toFixed(1)} is not ${check.band} — wrong scene in the render`);
    }
  } finally {
    rmSync(frameDir, { recursive: true, force: true });
  }
}

// --- Step 5: write POST.json to the output directory ------------------------
const postOut = join(OUTPUT_DIR, 'POST.json');
writeFileSync(postOut, JSON.stringify({ url: POST_URL }) + '\n');
console.log(`agent-desk: wrote ${postOut}`);
if (existsSync(videoOut)) console.log(`agent-desk: wrote ${videoOut}`);
console.log('agent-desk: done.');
