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
const MAX_RUN_MS = 6 * 60000;   // אחרי זה לא מתחילים דפים חדשים (מה שלא נקרא חוזר לתור בשרת)
const PAGE_MS = 40000;          // זמן מקסימלי לדף אחד

if (!SERVER || !SECRET) { console.log("missing READER_URL / READER_SECRET"); process.exit(1); }

async function api(what, body, timeoutMs = 60000) {
  for (let attempt = 1; ; attempt++) {
    try { return await apiOnce(what, body, timeoutMs); }
    catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 5000 * attempt)); // תקלה רגעית בשרת: מנסים שוב
    }
  }
}

async function apiOnce(what, body, timeoutMs) {
  const res = await fetch(`${SERVER}?worker=${what}`, {
    method: body ? "POST" : "GET",
    headers: { "x-worker-secret": SECRET, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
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
    const res = await page.goto(job.url, { waitUntil: "domcontentloaded", timeout: 25000 });
    out.status_code = res?.status() || 0;
    if (isGoogle(job.url)) {
      // קישור של Google News: מחכים שהדפדפן יעבור לאתר של הכתבה
      await page.waitForURL((u) => !/(^|\.)google\.com$/.test(u.hostname), { timeout: 12000 }).catch(() => {});
    } else {
      const wait = Math.min(Math.max(Number(job.wait_ms) || 7000, 2000), 15000);
      await page.waitForLoadState("networkidle", { timeout: wait }).catch(() => {});
      await page.waitForTimeout(Math.round(wait / 3));
      // דף ביניים של "בודקים את הדפדפן": נותנים לו כמה שניות להסתיים מעצמו
      for (let i = 0; i < 3 && /just a moment|checking your browser|רק רגע/i.test(await page.title().catch(() => "")); i++) await page.waitForTimeout(3000);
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

/** דף אחד, עם תקרת זמן קשיחה: דף שנתקע לא עוצר את כל השאר. */
function readCapped(job) {
  return Promise.race([read(job), new Promise((r) => setTimeout(() => r({ id: job.id, final_url: "", status_code: 0, markdown: "" }), PAGE_MS))]);
}

const started = Date.now();
let pages = 0, empty = 0, rounds = 0;
const problems = [];
try {
  while (Date.now() - started < MAX_RUN_MS) {
    const { jobs } = await api("jobs");
    if (!jobs?.length) break;
    rounds++;
    // החדשים קודם (למשל בדיקה ידנית מדף הניהול), והתוצאות נשלחות לשרת אחרי כל קבוצה קטנה – לא בסוף
    jobs.sort((a, b) => b.id - a.id);
    for (let i = 0; i < jobs.length && Date.now() - started < MAX_RUN_MS; i += PARALLEL) {
      const results = await Promise.all(jobs.slice(i, i + PARALLEL).map(readCapped));
      pages += results.length;
      empty += results.filter((r) => !r.markdown && !r.final_url).length;
      // השרת שומר את התוצאות ועונה מיד; הטיפול בהן ממשיך אצלו ברקע
      await api("results", { results }).catch((e) => { problems.push(String(e?.message || e)); });
    }
  }
} catch (e) {
  // תקלה בחיבור לשרת: לא מסמנים את הריצה ככושלת (המשימות חוזרות לתור וייקראו בריצה הבאה)
  problems.push(String(e?.message || e));
} finally {
  await browser?.close().catch(() => {});
}
console.log(`rounds=${rounds} pages=${pages} failed=${empty}${problems.length ? " problems=" + problems.slice(0, 3).join(" | ") : ""}`);
// יציאה מפורשת: בלי זה תהליכים של הדפדפן נשארים פתוחים, והריצה נתקעת עד ש-GitHub עוצר אותה כ"נכשלה"
process.exit(0);
