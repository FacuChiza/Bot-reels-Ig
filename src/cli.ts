import { parseArgs } from "node:util";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { loadConfig, MAX_TAGS_PER_COMMENT, type Config } from "./config.js";
import { comboKey, loadAccounts, pickCombo, pickTemplate, renderComment } from "./accounts.js";
import { Store } from "./store.js";
import { checkGate, effectiveLimits, nextDelayMs, randomBetween, type Counters } from "./limiter.js";
import { BlockedError, LoggedOutError, ReelSession, isLoggedIn, openBrowser, parseReelUrl, waitForManualLogin } from "./instagram.js";

const WEEK = 7 * 24 * 60 * 60 * 1000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const log = (msg: string) => console.log(`[${new Date().toLocaleTimeString()}] ${msg}`);

function counters(store: Store, now: number): Counters {
  return {
    sentLastHour: store.sentLastHour(now),
    sentLastDay: store.sentLastDay(now),
    recentBlocks: store.blocksSince(now - WEEK),
  };
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim().toLowerCase();
  } finally {
    rl.close();
  }
}

async function cmdLogin(cfg: Config): Promise<void> {
  const ctx = await openBrowser(cfg);
  try {
    if (await isLoggedIn(ctx)) {
      log("Ya hay una sesión guardada.");
      return;
    }
    log("Logueate en la ventana que se abrió. Tenés 5 minutos.");
    await waitForManualLogin(ctx);
    log(`Sesión guardada en ${cfg.profileDir}/`);
  } finally {
    await ctx.close();
  }
}

function cmdStatus(cfg: Config): void {
  const store = new Store(cfg.dbPath);
  const now = Date.now();
  const c = counters(store, now);
  const lim = effectiveLimits(cfg, c);
  const gate = checkGate(cfg, c, now);
  console.log(`Última hora: ${c.sentLastHour}/${lim.perHour}`);
  console.log(`Últimas 24 h: ${c.sentLastDay}/${lim.perDay}`);
  console.log(`Bloqueos en 7 días: ${c.recentBlocks.length}`);
  console.log(gate.ok ? "Estado: puede comentar" : `Estado: en pausa, ${gate.reason}`);
  for (const r of store.countByReel()) console.log(`  reel ${r.reelId}: ${r.n} comentarios`);
  store.close();
}

interface RunOptions {
  reel: string;
  tags: number;
  max: number;
  live: boolean;
}

async function cmdRun(cfg: Config, opts: RunOptions): Promise<number> {
  if (!existsSync(cfg.accountsFile)) {
    console.error(`No existe ${cfg.accountsFile}. Copiá accounts.example.txt y cargá tus cuentas.`);
    return 1;
  }
  const accounts = loadAccounts(cfg.accountsFile, [cfg.ownUsername]);
  if (accounts.length < opts.tags) {
    console.error(`La base tiene ${accounts.length} cuentas y pediste ${opts.tags} por comentario.`);
    return 1;
  }
  const reel = parseReelUrl(opts.reel);
  const store = new Store(cfg.dbPath);

  if (!opts.live) {
    log(`Simulación (no publica nada). Reel ${reel.id}, ${accounts.length} cuentas, ${opts.tags} por comentario.`);
    const used = store.usedCombos(reel.id);
    const usage = store.accountUsage(reel.id);
    let tpl: string | null = null;
    for (let i = 0; i < opts.max; i++) {
      const combo = pickCombo({ accounts, size: opts.tags, usedCombos: used, usage, maxUsesPerAccount: cfg.maxUsesPerAccountPerReel });
      if (!combo) {
        log("No quedan combinaciones válidas para este reel.");
        break;
      }
      used.add(comboKey(combo));
      for (const a of combo) usage.set(a, (usage.get(a) ?? 0) + 1);
      tpl = pickTemplate(cfg.templates, tpl);
      console.log(`  ${i + 1}. ${renderComment(tpl, combo)}`);
    }
    const sec = (nextDelayMs(cfg) / 1000).toFixed(0);
    log(`Con tu config real habría ~${sec} s entre comentarios. Para publicar: agregá --live`);
    store.close();
    return 0;
  }

  const ctx = await openBrowser(cfg);
  let stopping = false;
  process.once("SIGINT", () => {
    stopping = true;
    log("Ctrl+C: termino el comentario en curso y cierro.");
  });

  try {
    const session = await ReelSession.open(ctx, reel.url);
    let lastTemplate: string | null = null;
    let sentThisRun = 0;
    let sinceVerify = 0;
    let sessionEnds = Date.now() + randomBetween(cfg.sessionMinutes) * 60_000;

    while (!stopping && sentThisRun < opts.max) {
      const now = Date.now();

      if (now >= sessionEnds) {
        const breakMs = randomBetween(cfg.sessionBreakMinutes) * 60_000;
        log(`Fin de la tanda. Pausa de ${Math.round(breakMs / 60_000)} min.`);
        await sleep(breakMs);
        sessionEnds = Date.now() + randomBetween(cfg.sessionMinutes) * 60_000;
        await session.reload();
        continue;
      }

      const gate = checkGate(cfg, counters(store, now), now);
      if (!gate.ok) {
        const waitMs = gate.retryAt - now;
        log(`En pausa: ${gate.reason}. Vuelvo a intentar ${new Date(gate.retryAt).toLocaleString()}.`);
        if (waitMs > 6 * 60 * 60 * 1000) {
          log("La pausa es de más de 6 horas. Cierro; volvé a correrlo después.");
          break;
        }
        await sleep(waitMs);
        await session.reload();
        continue;
      }

      const combo = pickCombo({
        accounts,
        size: opts.tags,
        usedCombos: store.usedCombos(reel.id),
        usage: store.accountUsage(reel.id),
        maxUsesPerAccount: cfg.maxUsesPerAccountPerReel,
      });
      if (!combo) {
        log("No quedan combinaciones válidas para este reel. Terminé.");
        break;
      }
      lastTemplate = pickTemplate(cfg.templates, lastTemplate);
      const text = renderComment(lastTemplate, combo);

      await session.comment(text);
      store.addComment({ reelId: reel.id, comboKey: comboKey(combo), text, at: Date.now() });
      sentThisRun++;
      sinceVerify++;
      log(`Comentario ${sentThisRun}: ${text}`);

      if (cfg.verifyEvery > 0 && sinceVerify >= cfg.verifyEvery) {
        sinceVerify = 0;
        console.log("\nRevisá desde otra cuenta o sin sesión si se ven estos comentarios:");
        for (const t of store.recentTexts(reel.id, 3)) console.log(`  - ${t}`);
        const ans = await ask("¿Se ven? (s/n): ");
        if (ans !== "s" && ans !== "si" && ans !== "sí") {
          store.addEvent("hidden", `reel ${reel.id}`, Date.now());
          log("Comentarios ocultos: freno. Seguir no suma chances y suma riesgo.");
          break;
        }
      }

      if (sentThisRun < opts.max && !stopping) {
        const delay = nextDelayMs(cfg);
        log(`Próximo en ${Math.round(delay / 1000)} s.`);
        await sleep(delay);
      }
    }
    log(`Listo. Publicados en esta corrida: ${sentThisRun}.`);
    return 0;
  } catch (err) {
    if (err instanceof BlockedError) {
      store.addEvent("block", err.message, Date.now());
      log(`BLOQUEO: ${err.message}. Freno todo; el bot no va a comentar hasta que pase el enfriamiento.`);
      return 2;
    }
    if (err instanceof LoggedOutError) {
      store.addEvent("logout", err.message, Date.now());
      log(`SESIÓN: ${err.message}. Entrá a mano a Instagram, resolvé lo que pida y no corras el bot por hoy.`);
      return 3;
    }
    throw err;
  } finally {
    await ctx.close().catch(() => undefined);
    store.close();
  }
}

const USAGE = `Uso:
  npm run login
  npm run start -- --reel <url> [--tags N] [--max N] [--live]
  npm run status

Sin --live solo simula y muestra los comentarios que haría.`;

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      reel: { type: "string" },
      tags: { type: "string" },
      max: { type: "string" },
      live: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const cmd = positionals[0];
  if (values.help || !cmd) {
    console.log(USAGE);
    return 0;
  }
  const cfg = loadConfig();

  switch (cmd) {
    case "login":
      await cmdLogin(cfg);
      return 0;
    case "status":
      cmdStatus(cfg);
      return 0;
    case "run": {
      if (!values.reel) {
        console.error("Falta --reel <url>");
        return 1;
      }
      const tags = values.tags ? Number(values.tags) : cfg.tagsPerComment;
      if (!Number.isInteger(tags) || tags < 1 || tags > MAX_TAGS_PER_COMMENT) {
        console.error(`--tags debe ser un entero entre 1 y ${MAX_TAGS_PER_COMMENT}`);
        return 1;
      }
      const max = values.max ? Number(values.max) : values.live ? cfg.maxPerDay : 10;
      if (!Number.isInteger(max) || max < 1) {
        console.error("--max debe ser un entero positivo");
        return 1;
      }
      return cmdRun(cfg, { reel: values.reel, tags, max, live: values.live });
    }
    default:
      console.error(`Comando desconocido: ${cmd}\n\n${USAGE}`);
      return 1;
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
