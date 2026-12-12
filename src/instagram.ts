import { chromium, type BrowserContext, type Locator, type Page, type Response } from "playwright";
import type { Config } from "./config.js";

export class BlockedError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "BlockedError";
  }
}

export class LoggedOutError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "LoggedOutError";
  }
}

const BLOCK_PATTERNS = [
  /try again later/i,
  /action blocked/i,
  /we restrict certain activity/i,
  /int[ée]ntalo de nuevo m[áa]s tarde/i,
  /vuelve a intentarlo m[áa]s tarde/i,
  /restringimos ciertas actividades/i,
  /acci[óo]n bloqueada/i,
];

const CHALLENGE_URL = /\/(challenge|accounts\/suspended|accounts\/disabled|accounts\/login)\b/;

/** Acepta /reel/<code>, /reels/<code> y /p/<code>. */
export function parseReelUrl(input: string): { id: string; url: string } {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    throw new Error(`URL inválida: ${input}`);
  }
  if (!/(^|\.)instagram\.com$/.test(u.hostname)) throw new Error("La URL tiene que ser de instagram.com");
  const m = u.pathname.match(/^\/(?:[^/]+\/)?(?:reels?|p)\/([A-Za-z0-9_-]+)/);
  if (!m?.[1]) throw new Error("No encuentro el código del reel en la URL");
  return { id: m[1], url: `https://www.instagram.com/reel/${m[1]}/` };
}

export async function openBrowser(cfg: Config): Promise<BrowserContext> {
  return chromium.launchPersistentContext(cfg.profileDir, {
    headless: false,
    ...(cfg.browserChannel === "chromium" ? {} : { channel: cfg.browserChannel }),
    viewport: null,
    locale: "es-AR",
  });
}

export async function isLoggedIn(ctx: BrowserContext): Promise<boolean> {
  const cookies = await ctx.cookies("https://www.instagram.com");
  return cookies.some((c) => c.name === "sessionid" && c.value.length > 0);
}

/** Abre Instagram y espera hasta 5 minutos a que el usuario se loguee a mano. */
export async function waitForManualLogin(ctx: BrowserContext): Promise<void> {
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto("https://www.instagram.com/accounts/login/");
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    if (await isLoggedIn(ctx)) return;
    await page.waitForTimeout(2000);
  }
  throw new LoggedOutError("No se completó el login en 5 minutos");
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const jitter = (min: number, max: number) => Math.round(min + Math.random() * (max - min));

async function assertNotBlocked(page: Page): Promise<void> {
  if (CHALLENGE_URL.test(page.url())) {
    throw new LoggedOutError(`Instagram pidió verificación o cerró la sesión: ${page.url()}`);
  }
  const body = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
  const hit = BLOCK_PATTERNS.find((p) => p.test(body));
  if (hit) throw new BlockedError(`Instagram mostró un aviso de bloqueo (${hit.source})`);
}

function commentBox(page: Page): Locator {
  return page
    .locator(
      [
        'textarea[aria-label*="coment" i]',
        'textarea[aria-label*="comment" i]',
        '[contenteditable="true"][aria-label*="coment" i]',
        '[contenteditable="true"][aria-label*="comment" i]',
        "form textarea",
      ].join(", "),
    )
    .first();
}

function isAddCommentResponse(r: Response): boolean {
  return r.request().method() === "POST" && /\/comments\/[^/]+\/add\/?/.test(r.url());
}

export class ReelSession {
  private constructor(private readonly page: Page) {}

  static async open(ctx: BrowserContext, reelUrl: string): Promise<ReelSession> {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(reelUrl, { waitUntil: "domcontentloaded" });
    await sleep(jitter(3000, 6000));
    await assertNotBlocked(page);
    if (!(await isLoggedIn(ctx))) throw new LoggedOutError("No hay sesión. Corré primero: npm run login");
    await commentBox(page).waitFor({ state: "visible", timeout: 20000 });
    return new ReelSession(page);
  }

  async reload(): Promise<void> {
    await this.page.reload({ waitUntil: "domcontentloaded" });
    await sleep(jitter(3000, 6000));
    await assertNotBlocked(this.page);
  }

  async comment(text: string): Promise<void> {
    const box = commentBox(this.page);
    await box.click();
    await sleep(jitter(400, 1200));

    // Tipeo carácter por carácter. Cada mención termina en espacio para cerrar el autocompletado
    // y que Enter o "Publicar" no elija una sugerencia distinta.
    for (const ch of `${text} `) {
      await this.page.keyboard.type(ch, { delay: jitter(40, 160) });
    }
    await sleep(jitter(800, 2000));

    const responsePromise = this.page.waitForResponse(isAddCommentResponse, { timeout: 20000 }).catch(() => null);
    const form = this.page.locator("form", { has: box });
    const postButton = form.getByRole("button", { name: /^(post|publicar)$/i }).first();
    if (await postButton.isVisible().catch(() => false)) {
      await postButton.click();
    } else {
      await this.page.keyboard.press("Enter");
    }

    const res = await responsePromise;
    await sleep(jitter(1500, 3000));
    await assertNotBlocked(this.page);

    if (!res) {
      throw new Error("No pude confirmar que Instagram recibió el comentario. Freno por las dudas.");
    }
    const body: unknown = await res.json().catch(() => null);
    const payload = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    if (!res.ok() || payload["status"] !== "ok") {
      const msg = String(payload["message"] ?? res.status());
      if (res.status() === 429 || /feedback_required|spam|limit|try again/i.test(msg) || payload["spam"] === true) {
        throw new BlockedError(`Instagram rechazó el comentario: ${msg}`);
      }
      throw new Error(`Instagram respondió con error: ${msg}`);
    }
  }
}
