import type { Config, Range } from "./config.js";
import type { Rng } from "./accounts.js";

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export interface Counters {
  sentLastHour: number;
  sentLastDay: number;
  /** Timestamps de bloqueos de los últimos 7 días, del más nuevo al más viejo. */
  recentBlocks: number[];
}

export type Gate = { ok: true } | { ok: false; reason: string; retryAt: number };

/** Hay reincidencia si hubo 2 o más bloqueos en la última semana: se baja el ritmo a la mitad. */
export function effectiveLimits(cfg: Config, c: Counters): { perHour: number; perDay: number } {
  const factor = c.recentBlocks.length >= 2 ? 0.5 : 1;
  return {
    perHour: Math.max(1, Math.floor(cfg.maxPerHour * factor)),
    perDay: Math.max(1, Math.floor(cfg.maxPerDay * factor)),
  };
}

function nextActiveStart(cfg: Config, now: Date): number {
  const d = new Date(now);
  d.setMinutes(0, 0, 0);
  if (now.getHours() >= cfg.activeHours.end) d.setDate(d.getDate() + 1);
  d.setHours(cfg.activeHours.start);
  return d.getTime();
}

export function checkGate(cfg: Config, c: Counters, nowMs: number): Gate {
  const now = new Date(nowMs);

  const lastBlock = c.recentBlocks[0];
  if (lastBlock !== undefined) {
    const cooldown = c.recentBlocks.length >= 2 ? cfg.repeatBlockCooldownDays * DAY : cfg.blockCooldownHours * HOUR;
    const until = lastBlock + cooldown;
    if (nowMs < until) {
      return { ok: false, reason: `enfriamiento por bloqueo hasta ${new Date(until).toLocaleString()}`, retryAt: until };
    }
  }

  const h = now.getHours();
  if (h < cfg.activeHours.start || h >= cfg.activeHours.end) {
    return { ok: false, reason: "fuera del horario activo", retryAt: nextActiveStart(cfg, now) };
  }

  const lim = effectiveLimits(cfg, c);
  if (c.sentLastDay >= lim.perDay) {
    return { ok: false, reason: `tope diario (${lim.perDay}) alcanzado`, retryAt: nowMs + HOUR };
  }
  if (c.sentLastHour >= lim.perHour) {
    return { ok: false, reason: `tope por hora (${lim.perHour}) alcanzado`, retryAt: nowMs + 10 * MIN };
  }
  return { ok: true };
}

export function randomBetween(r: Range, rng: Rng = Math.random): number {
  return r.min + rng() * (r.max - r.min);
}

/** Pausa entre comentarios: uniforme en [min, max], con un 10% de pausas más largas para romper patrones. */
export function nextDelayMs(cfg: Config, rng: Rng = Math.random): number {
  let sec = randomBetween({ min: cfg.minDelaySec, max: cfg.maxDelaySec }, rng);
  if (rng() < 0.1) sec *= 1.5 + rng();
  return Math.round(sec * 1000);
}
