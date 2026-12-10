// Проход по сайту для видео: отдельное окно Chrome без интерфейса, видимый курсор, сцены в темпе озвучки.
// Запись: OpenScreen (окно «Footnote demo», Enter после старта записи) или флаг --record: кадры берёт сам Chrome
// (screencast протокола отладки, 1920×1080) и собирает <out-dir>/raw.mp4 через ffmpeg.
// Запуск: node scripts/demo/walkthrough.mjs <out-dir> [--record] [site]. Нужен Google Chrome. Сеть: сайт и Base Sepolia.
// Арена создаёт гостевой ключ в профиле <out-dir>/chrome: его адрес попадает в scenes.json для исключения из статистики.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const record = args.includes("--record");
const [outDir, site = "https://play.nofootnote.workers.dev"] = args.filter((arg) => arg !== "--record");
if (!outDir) throw new Error("Usage: node scripts/demo/walkthrough.mjs <out-dir> [--record] [site]");
mkdirSync(outDir, { recursive: true });
const framesDir = join(outDir, "frames");
if (record) {
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir);
}
const port = 9333;
// Чужой Chrome с отладкой на этом порту получил бы наши команды и гостевой ключ в своём профиле.
const busy = await fetch(`http://127.0.0.1:${port}/json/version`).then(
  () => true,
  () => false,
);
if (busy) throw new Error(`Port ${port} is already used by another debugging browser. Close it first.`);
const chrome = spawn(
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  [
    `--user-data-dir=${join(outDir, "chrome")}`,
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-position=0,0",
    "--window-size=1440,900",
    "--hide-crash-restore-bubble",
    // Перекрытое окно Chrome иначе замедляет таймеры и останавливает анимацию.
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    `--app=data:text/html,<title>Footnote demo</title><body style="margin:0;background:%23000"></body>`,
  ],
  { stdio: "ignore" },
);

async function target() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((entry) => entry.type === "page" && entry.url.startsWith("data:text/html"));
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error("Chrome did not start");
}

// Chrome закрывается при любом исходе, в том числе при ошибке сцены.
const stop = () => chrome.kill();
process.on("exit", stop);
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));
const ws = new WebSocket(await target());
ws.addEventListener("close", () => {
  for (const reject of pending.values()) reject({ error: { message: "Chrome closed the connection" } });
});
await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
let nextId = 0;
const pending = new Map();
const frames = [];
ws.addEventListener("message", ({ data }) => {
  const message = JSON.parse(data);
  if (message.method === "Page.screencastFrame") {
    const { data: jpeg, metadata, sessionId } = message.params;
    const file = `${String(frames.length).padStart(6, "0")}.jpg`;
    writeFileSync(join(framesDir, file), Buffer.from(jpeg, "base64"));
    frames.push({ file, at: metadata.timestamp });
    send("Page.screencastFrameAck", { sessionId });
    return;
  }
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
});
function send(method, params = {}) {
  const id = ++nextId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) =>
    pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result))),
  );
}
async function evaluate(expression) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

// Курсор и плавные движения живут на странице: так их видно в записи окна.
const helpers = `
(() => {
  if (window.__demo) return;
  const cursor = document.createElement("div");
  cursor.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24"><path d="M4 2l16 10-7 1.5L9.5 21z" fill="%23141414" stroke="white" stroke-width="1.5"/></svg>'.replace("%23", "#");
  cursor.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transition:transform .9s cubic-bezier(.4,0,.2,1);transform:translate(720px,520px)";
  const ring = document.createElement("div");
  ring.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:50%;border:3px solid %23c8102e;opacity:0;transition:opacity .4s,transform .4s".replace("%23", "#");
  const attach = () => { document.body.append(cursor, ring); };
  document.body ? attach() : addEventListener("DOMContentLoaded", attach);
  let x = 720, y = 520;
  const find = (selector, text) => [...document.querySelectorAll(selector)].find((el) => !text || el.textContent.includes(text));
  window.__demo = {
    async move(selector, text) {
      const el = find(selector, text);
      if (!el) throw new Error("not found: " + selector + " " + (text ?? ""));
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      await new Promise((r) => setTimeout(r, 700));
      const r = el.getBoundingClientRect();
      x = r.left + Math.min(r.width / 2, 120); y = r.top + r.height / 2;
      cursor.style.transform = "translate(" + x + "px," + y + "px)";
      await new Promise((r) => setTimeout(r, 950));
      return el;
    },
    async point(selector, text) {
      const el = find(selector, text);
      if (!el) throw new Error("not found: " + selector + " " + (text ?? ""));
      const r = el.getBoundingClientRect();
      x = r.left + Math.min(r.width / 2, 120); y = Math.min(r.top + r.height / 2, innerHeight - 24);
      cursor.style.transform = "translate(" + x + "px," + y + "px)";
      await new Promise((r) => setTimeout(r, 950));
    },
    async click(selector, text) {
      const el = await this.move(selector, text);
      ring.style.left = x + "px"; ring.style.top = y + "px";
      ring.style.opacity = "1"; ring.style.transform = "scale(1.4)";
      setTimeout(() => { ring.style.opacity = "0"; ring.style.transform = "scale(1)"; }, 350);
      el.click();
      await new Promise((r) => setTimeout(r, 400));
    },
    async scrollTo(selector, text, block = "start") {
      const el = find(selector, text);
      if (!el) throw new Error("not found: " + selector);
      el.scrollIntoView({ block, behavior: "smooth" });
      await new Promise((r) => setTimeout(r, 1200));
    },
    async glide(pixels, ms) {
      const start = scrollY, t0 = performance.now();
      await new Promise((done) => {
        const step = (t) => {
          const k = Math.min(1, (t - t0) / ms);
          scrollTo(0, start + pixels * (1 - Math.cos(Math.PI * k)) / 2);
          k < 1 ? setTimeout(() => step(performance.now()), 16) : done();
        };
        step(performance.now());
      });
    },
    waitFor(selector, text, ms = 120000) {
      return new Promise((resolve, reject) => {
        const t0 = Date.now();
        const tick = () => {
          if (find(selector, text)) return resolve(true);
          if (Date.now() - t0 > ms) return reject(new Error("timeout: " + selector + " " + (text ?? "")));
          setTimeout(tick, 250);
        };
        tick();
      });
    },
  };
})();`;

await send("Page.enable");
await send("Runtime.enable");
await send("Page.addScriptToEvaluateOnNewDocument", { source: helpers });
// На /stats только оценка моделей: живые счётчики засчитали бы гостя этой же записи, его адрес исключается
// из статистики уже после съёмки (аудит M5-01).
await send("Page.addScriptToEvaluateOnNewDocument", {
  source: `if (location.pathname.startsWith("/stats")) {
    const hide = () => {
      const style = document.createElement("style");
      style.textContent = ".stats, .status-message, .read-message { display: none !important; }";
      document.head.append(style);
    };
    document.head ? hide() : document.addEventListener("DOMContentLoaded", hide, { once: true });
  }`,
});
// Запись: 1440×810 CSS-пикселей с масштабом 4/3 дают кадр 1920×1080. Тема светлая при любой теме системы.
await send("Emulation.setDeviceMetricsOverride", {
  width: 1440,
  height: record ? 810 : 900,
  deviceScaleFactor: record ? 4 / 3 : 0,
  mobile: false,
});
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });

const started = Date.now();
const scenes = [];
const mark = (scene) => {
  scenes.push({ scene, at: (Date.now() - started) / 1000, epoch: Date.now() / 1000 });
  console.log(`${scenes.at(-1).at.toFixed(1)}s ${scene}`);
};
// Титульная карточка в шрифтах сайта: страница сайта загружается, затем её содержимое заменяется.
async function card(html) {
  await go("/card");
  await evaluate(`document.fonts.ready.then(() => {
    document.body.innerHTML = ${JSON.stringify(
      `<div style="height:100vh;display:grid;place-content:center;text-align:center;background:var(--paper);color:var(--ink);font-family:var(--serif)">${html}</div>`,
    )};
    return document.fonts.ready;
  })`);
}
async function go(path) {
  await send("Page.navigate", { url: site + path });
  await sleep(500);
  await evaluate(
    `new Promise((r) => document.readyState === "complete" ? r() : addEventListener("load", r, { once: true }))`,
  );
  await evaluate(helpers);
}
const demo = (call) => {
  if (process.env.DEMO_DEBUG) console.log(`  ${((Date.now() - started) / 1000).toFixed(1)}s ${call}`);
  return evaluate(`Promise.resolve(window.__demo.${call}).then(() => null)`);
};

if (record) {
  await card("");
  await send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1080 });
} else {
  console.log("Window «Footnote demo» is open. Start recording it in OpenScreen, then press Enter here.");
  await new Promise((resolve) => process.stdin.once("data", resolve));
  process.stdin.pause();
  // Чёрный кадр 2 секунды: по нему видео сводится со временем сцен.
  await sleep(2000);
}
mark("start");
await card(
  `<div style="font-size:150px;font-weight:900;letter-spacing:-0.02em;line-height:1">Footnote<sup style="color:var(--failed);font-size:0.4em">1</sup></div>
   <p style="font-size:34px;margin:36px 0 0"><sup style="color:var(--failed)">1</sup> No footnote, no trade.</p>
   <p style="font:20px var(--mono);color:var(--muted);margin-top:44px">An AI stock agent that cannot trade on a number it cannot prove · Base Sepolia</p>`,
);
mark("intro");
await sleep(3000);

await go("/");
await demo(`waitFor("button", "Circle · +627%")`);
mark("arena");
await sleep(1200);
await demo(`click("button", "Circle · +627%")`);
await demo(`move("#note")`);
await sleep(2500);
await demo(`click("button.primary", "Play")`);
mark("play");
// Адрес гостя пишется сразу: даже если съёмка прервётся, его можно исключить из статистики.
await demo(`waitFor(".form-actions .num", "", 60000)`);
const player = await evaluate(`document.querySelector(".form-actions .num")?.title ?? null`);
writeFileSync(join(outDir, "player.txt"), `${player}\n`);
await demo(`waitFor(".claim-stage-final", "", 240000)`);
mark("verdict");
// Сначала зачёркнутые цифра и BUY, затем плавно вниз к проверкам, правде из отчёта и причине.
await demo(`scrollTo(".claim-stage", "", "start")`);
await demo(`point(".claim-decision")`);
await sleep(2500);
await demo(`glide(150, 1500)`);
await demo(`point(".stage-checks")`);
await sleep(6500);
await demo(`point(".stage-truth")`);
await sleep(4000);
await demo(`point(".stage-reason")`);
await sleep(3500);
await go("/facts/1876042");
await demo(`waitFor("h1", "")`);
mark("facts");
await sleep(2500);
await demo(`glide(520, 3500)`);
await sleep(3500);

await go("/agent");
await demo(`waitFor("td", "Transcript matches the on-chain hash", 60000)`);
mark("agent");
await sleep(4000);
await demo(`scrollTo("h2", "Open positions")`);
await demo(`move("td", "Transcript matches the on-chain hash")`);
await sleep(7000);
await demo(`scrollTo("h2", "Model decisions")`);
await demo(`glide(700, 6000)`);
await sleep(2000);

await demo(`scrollTo("h2", "Replay")`);
mark("replay");
await demo(`move("td", "Revenue growth falls below")`);
await sleep(11000);

await go("/stats");
await demo(`waitFor("h1", "Arena statistics", 60000)`);
mark("stats");
await sleep(2500);
await demo(`scrollTo(".evaluation-sieve", "")`);
await sleep(4500);
await demo(`glide(330, 3000)`);
await sleep(4000);
await card(
  `<div style="font-size:110px;font-weight:900;letter-spacing:-0.02em;line-height:1">Footnote<sup style="color:var(--failed);font-size:0.4em">1</sup></div>
   <p style="font:34px var(--mono);margin:40px 0 0">play.nofootnote.workers.dev</p>
   <p style="font-size:22px;color:var(--muted);margin-top:36px">Base Sepolia · test tokens and paper money · not investment advice</p>`,
);
mark("outro");
await sleep(4500);
mark("end");

let recordStart = null;
if (record) {
  await send("Page.stopScreencast");
  await sleep(500);
  recordStart = frames[0]?.at ?? null;
  // Кадры приходят только при изменениях: длительность каждого до следующего, затем постоянные 30 кадров/с.
  const list = frames.map(({ file, at }, index) => {
    // Последний кадр держится до конца сцены "end": статичная карточка новых кадров не даёт.
    const next = frames[index + 1]?.at ?? Math.max(at + 1, (scenes.at(-1)?.epoch ?? at) + 0.5);
    return `file '${file}'\nduration ${Math.max(0.001, next - at).toFixed(4)}`;
  });
  writeFileSync(
    join(framesDir, "list.txt"),
    `ffconcat version 1.0\n${list.join("\n")}\nfile '${frames.at(-1)?.file}'\n`,
  );
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      join(framesDir, "list.txt"),
      "-vf",
      "fps=30,scale=1920:1080:flags=lanczos,format=yuv420p",
      "-c:v",
      "libx264",
      "-crf",
      "16",
      "-preset",
      "slow",
      join(outDir, "raw.mp4"),
    ],
    { stdio: "inherit" },
  );
}
writeFileSync(join(outDir, "scenes.json"), JSON.stringify({ site, player, recordStart, scenes }, null, 2));
console.log(
  `Done.${record ? ` Video: ${join(outDir, "raw.mp4")}.` : " Stop the recording."} Player address: ${player}. Scenes: ${join(outDir, "scenes.json")}`,
);
ws.close();
process.exit(0);
