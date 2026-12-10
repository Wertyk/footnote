// Сводит запись (--record или OpenScreen) с озвучкой Phonon по времени сцен из walkthrough.mjs.
// node scripts/demo/mux.mjs <recording.mp4> <scenes.json> <voice-dir> <offset> <out.mp4>
// offset: секунда записи, с которой начинается ролик (сцена "intro", без неё "arena"), или auto для записи --record.
// voice-dir: seg1.wav … seg6.wav.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [recording, scenesFile, voiceDir, offsetText, out] = process.argv.slice(2);
if (!out)
  throw new Error("Usage: node scripts/demo/mux.mjs <recording> <scenes.json> <voice-dir> <offset> <out>");
const { scenes, recordStart } = JSON.parse(readFileSync(scenesFile, "utf8"));
const base =
  scenes.find((entry) => entry.scene === "intro") ?? scenes.find((entry) => entry.scene === "arena");
if (!base) throw new Error("No intro or arena scene");
if (offsetText === "auto" && !(recordStart && base.epoch))
  throw new Error("auto offset needs a --record run");
const offset = offsetText === "auto" ? base.epoch - recordStart : Number(offsetText);
const at = (name) => {
  const scene = scenes.find((entry) => entry.scene === name);
  if (!scene) throw new Error(`No scene ${name}`);
  return scene.at - base.at;
};
const duration = (file) =>
  Number(
    execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]),
  );

// Фрагмент озвучки начинается со своей сцены, но не раньше конца предыдущего.
const cues = [
  ["arena", 0.8],
  ["verdict", 0.3],
  ["facts", 0.3],
  ["agent", 0.3],
  ["replay", 0.2],
  ["stats", 0.3],
];
let free = 0;
const placed = cues.map(([scene, lead], index) => {
  const file = join(voiceDir, `seg${index + 1}.wav`);
  const start = Math.max(at(scene) + lead, free);
  free = start + duration(file) + 0.4;
  return { file, start };
});
const lead = base.scene === "intro" ? 0 : 0.4;
const total = Math.max(at("end"), free + 0.8) + lead;
for (const { file, start } of placed) console.log(`${(start + lead).toFixed(2)}s ${file}`);
console.log(`total ${total.toFixed(2)}s`);
if (total > 135) throw new Error(`Video is ${total.toFixed(1)}s, over 2:15`);

const inputs = placed.flatMap(({ file }) => ["-i", file]);
const delays = placed
  .map(({ start }, index) => `[${index + 1}:a]adelay=${Math.round((start + lead) * 1000)}:all=1[a${index}]`)
  .join(";");
const mix = `${placed.map((_, index) => `[a${index}]`).join("")}amix=inputs=${placed.length}:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,apad[aout]`;
execFileSync(
  "ffmpeg",
  [
    "-y",
    "-ss",
    String(Math.max(0, offset - lead)),
    "-t",
    total.toFixed(2),
    "-i",
    recording,
    ...inputs,
    "-filter_complex",
    `${delays};${mix}`,
    "-map",
    "0:v",
    "-vf",
    "tpad=stop_mode=clone:stop_duration=30",
    "-map",
    "[aout]",
    "-t",
    total.toFixed(2),
    "-c:v",
    "libx264",
    "-crf",
    "18",
    "-preset",
    "slow",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    out,
  ],
  { stdio: "inherit" },
);
console.log(`Wrote ${out}`);
