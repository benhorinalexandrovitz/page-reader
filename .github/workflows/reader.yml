// קורא דפים כללי: מקבל מהשרת רשימת כתובות של דפים ציבוריים, פותח כל אחד בדפדפן Chrome רגיל,
// ומחזיר לשרת את הטקסט (markdown) ואת הכתובת הסופית. אין כאן שום מידע עסקי, ושום דבר לא נכתב ליומן חוץ ממספרים.
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const TURNDOWN = readFileSync(require.resolve("turndown/lib/turndown.browser.umd.js"), "utf8");
const SERVER = (process.env.READER_URL || "").trim();
const SECRET = (process.env.READER_SECRET || "").trim();
const PARALLEL = 3;
const MAX_RUN_MS = 6 * 60000;

if (!SERVER || !SECRET) { console.log("missing READER_URL / READER_SECRET"); process.exit(1); }

async function api(what, body) {
  const res = await fetch(`${SERVER}?worker=${what}`, {
    method: body ? "POST" : "GET",
    headers: { "x-worker-secret": SECRET, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(170000),
  });
  if (!res.ok) throw new Error(`server ${res.status}`);
  return await res.json();
}

async function launch() {
  const args = ["--disable-dev-shm-usage"];
  const tries = [
    () => chromium.launch({ channel: "chrome", args }),                                    // Chrome שמותקן במכונה של GitHub
    () => chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", args }),
    () => chromium.launch({ args }),
  ];
  for (const t of tries) { try { return await t(); } catch { /* הבא */ } }
  throw new Error("no browser");
}

let browser, context;
async function ctx() {
  if (context) return context;
  browser = await launch();
  // דפדפן רגיל בעברית ובשעון ישראל (בלי הסימון "Headless" בזיהוי הדפדפן)
  const ua = (await browser.version()).split("/").pop();
  context = await browser.newContext({
    locale: "he-IL", timezoneId: "Asia/Jerusalem", viewport: { width: 1366, height: 900 }, bypassCSP: true,
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ua} Safari/537.36`,
  });
  return context;
}

const isGoogle = (u) => /^https:\/\/news\.google\.com\//.test(u);

async function read(job) {
  const page = await (await ctx()).newPage();
  const out = { id: job.id, final_url: "", status_code: 0, markdown: "" };
  try {
    const res = await page.goto(job.url, { waitUntil: "domcontentloaded", timeout: 45000 });
    out.status_code = res?.status() || 0;
    if (isGoogle(job.url)) {
      // קישור של Google News: מחכים שהדפדפן יעבור לאתר של הכתבה
      await page.waitForURL((u) => !/(^|\.)google\.com$/.test(u.hostname), { timeout: 20000 }).catch(() => {});
    } else {
      const wait = Math.min(Math.max(Number(job.wait_ms) || 7000, 2000), 20000);
      await page.waitForLoadState("networkidle", { timeout: wait + 5000 }).catch(() => {});
      await page.waitForTimeout(Math.round(wait / 3));
      // דף ביניים של "בודקים את הדפדפן": נותנים לו כמה שניות להסתיים מעצמו
      for (let i = 0; i < 5 && /just a moment|checking your browser|רק רגע/i.test(await page.title().catch(() => "")); i++) await page.waitForTimeout(3000);
      out.markdown = await page.evaluate((src) => {
        if (!window.TurndownService) (0, eval)(src);
        document.querySelectorAll("script,style,noscript,svg,iframe,template,header,footer,nav,[role=navigation],[role=banner],[role=contentinfo]").forEach((e) => e.remove());
        document.querySelectorAll("a[href]").forEach((a) => a.setAttribute("href", a.href));
        document.querySelectorAll("img[src]").forEach((i) => i.setAttribute("src", i.src));
        const td = new window.TurndownService({ headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced" });
        return td.turndown(document.body || "").slice(0, 300000);
      }, TURNDOWN);
    }
    out.final_url = page.url();
  } catch {
    // דף שלא נטען חוזר ריק; השרת יחליט אם לנסות שוב
  } finally {
    await page.close().catch(() => {});
  }
  return out;
}

const started = Date.now();
let pages = 0, empty = 0, rounds = 0;
try {
  while (Date.now() - started < MAX_RUN_MS) {
    const { jobs } = await api("jobs");
    if (!jobs?.length) break;
    rounds++;
    const results = [];
    for (let i = 0; i < jobs.length; i += PARALLEL) results.push(...await Promise.all(jobs.slice(i, i + PARALLEL).map(read)));
    pages += results.length;
    empty += results.filter((r) => !r.markdown && !r.final_url).length;
    await api("results", { results });
  }
} finally {
  await browser?.close().catch(() => {});
}
console.log(`rounds=${rounds} pages=${pages} failed=${empty}`);
