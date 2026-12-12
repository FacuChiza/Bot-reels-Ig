import { readFileSync, existsSync } from "node:fs";

export interface Range {
  min: number;
  max: number;
}

export interface Config {
  tagsPerComment: number;
  maxPerHour: number;
  maxPerDay: number;
  minDelaySec: number;
  maxDelaySec: number;
  sessionMinutes: Range;
  sessionBreakMinutes: Range;
  activeHours: { start: number; end: number };
  maxUsesPerAccountPerReel: number;
  verifyEvery: number;
  blockCooldownHours: number;
  repeatBlockCooldownDays: number;
  templates: string[];
  ownUsername: string;
  browserChannel: "chrome" | "msedge" | "chromium";
  profileDir: string;
  dbPath: string;
  accountsFile: string;
}

export const MAX_TAGS_PER_COMMENT = 5;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(o: Record<string, unknown>, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
    throw new Error(`config.${key} debe ser un número entre ${min} y ${max}`);
  }
  return v;
}

function str(o: Record<string, unknown>, key: string): string {
  const v = o[key];
  if (typeof v !== "string") throw new Error(`config.${key} debe ser texto`);
  return v;
}

function range(o: Record<string, unknown>, key: string, min: number, max: number): Range {
  const v = o[key];
  if (!isRecord(v)) throw new Error(`config.${key} debe ser { min, max }`);
  const r = { min: num(v, "min", min, max), max: num(v, "max", min, max) };
  if (r.min > r.max) throw new Error(`config.${key}.min no puede ser mayor que max`);
  return r;
}

export function parseConfig(raw: unknown): Config {
  if (!isRecord(raw)) throw new Error("config.json debe ser un objeto");

  const hours = raw["activeHours"];
  if (!isRecord(hours)) throw new Error("config.activeHours debe ser { start, end }");

  const templates = raw["templates"];
  if (!Array.isArray(templates) || templates.length === 0 || !templates.every((t) => typeof t === "string" && t.includes("{tags}"))) {
    throw new Error('config.templates debe ser una lista no vacía y cada plantilla debe contener "{tags}"');
  }

  const channel = raw["browserChannel"];
  if (channel !== "chrome" && channel !== "msedge" && channel !== "chromium") {
    throw new Error('config.browserChannel debe ser "chrome", "msedge" o "chromium"');
  }

  const cfg: Config = {
    tagsPerComment: num(raw, "tagsPerComment", 1, MAX_TAGS_PER_COMMENT),
    maxPerHour: num(raw, "maxPerHour", 1, 60),
    maxPerDay: num(raw, "maxPerDay", 1, 200),
    minDelaySec: num(raw, "minDelaySec", 10, 3600),
    maxDelaySec: num(raw, "maxDelaySec", 10, 3600),
    sessionMinutes: range(raw, "sessionMinutes", 1, 600),
    sessionBreakMinutes: range(raw, "sessionBreakMinutes", 0, 1440),
    activeHours: { start: num(hours, "start", 0, 23), end: num(hours, "end", 1, 24) },
    maxUsesPerAccountPerReel: num(raw, "maxUsesPerAccountPerReel", 1, 100),
    verifyEvery: num(raw, "verifyEvery", 0, 1000),
    blockCooldownHours: num(raw, "blockCooldownHours", 1, 24 * 30),
    repeatBlockCooldownDays: num(raw, "repeatBlockCooldownDays", 1, 90),
    templates: templates as string[],
    ownUsername: str(raw, "ownUsername").replace(/^@/, "").toLowerCase(),
    browserChannel: channel,
    profileDir: str(raw, "profileDir"),
    dbPath: str(raw, "dbPath"),
    accountsFile: str(raw, "accountsFile"),
  };

  if (cfg.minDelaySec > cfg.maxDelaySec) throw new Error("config.minDelaySec no puede ser mayor que maxDelaySec");
  if (cfg.activeHours.start >= cfg.activeHours.end) throw new Error("config.activeHours.start debe ser menor que end");
  return cfg;
}

/** config.local.json (ignorado por git) pisa campos de config.json. */
export function loadConfig(path = "config.json", localPath = "config.local.json"): Config {
  const base: unknown = JSON.parse(readFileSync(path, "utf8"));
  const local: unknown = existsSync(localPath) ? JSON.parse(readFileSync(localPath, "utf8")) : {};
  if (!isRecord(base) || !isRecord(local)) throw new Error("config inválida");
  return parseConfig({ ...base, ...local });
}
