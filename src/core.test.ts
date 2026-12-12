import { test } from "node:test";
import assert from "node:assert/strict";
import { comboKey, parseAccounts, pickCombo, pickTemplate, renderComment } from "./accounts.js";
import { parseConfig, type Config } from "./config.js";
import { checkGate, effectiveLimits, nextDelayMs } from "./limiter.js";
import { Store } from "./store.js";
import { parseReelUrl } from "./instagram.js";
import { readFileSync } from "node:fs";

const cfg: Config = parseConfig(JSON.parse(readFileSync("config.json", "utf8")));
const HOUR = 3600_000;

function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 2 ** 32;
    return s / 2 ** 32;
  };
}

test("parseAccounts normaliza, deduplica y excluye la cuenta propia", () => {
  const out = parseAccounts("# comentario\n@Ana\nana\n beto.x \n\nyo", ["yo"]);
  assert.deepEqual(out, ["ana", "beto.x"]);
  assert.throws(() => parseAccounts("no valida!"));
});

test("pickCombo no repite combinaciones y respeta el tope por cuenta", () => {
  const accounts = ["a", "b", "c", "d", "e", "f"];
  const used = new Set<string>();
  const usage = new Map<string, number>();
  const rng = seeded(42);
  let n = 0;
  for (;;) {
    const c = pickCombo({ accounts, size: 2, usedCombos: used, usage, maxUsesPerAccount: 3, rng });
    if (!c) break;
    assert.equal(new Set(c).size, 2);
    const key = comboKey(c);
    assert.ok(!used.has(key), `combinación repetida ${key}`);
    used.add(key);
    for (const a of c) usage.set(a, (usage.get(a) ?? 0) + 1);
    n++;
  }
  for (const v of usage.values()) assert.ok(v <= 3);
  assert.equal(n, 9); // 6 cuentas * 3 usos / 2 por comentario
});

test("plantillas: nunca repite la anterior y renderiza menciones", () => {
  let last: string | null = null;
  for (let i = 0; i < 50; i++) {
    const t = pickTemplate(cfg.templates, last);
    assert.notEqual(t, last);
    last = t;
  }
  assert.equal(renderComment("Vamos {tags}!", ["a", "b"]), "Vamos @a @b!");
});

test("limiter: topes por hora y día, horario y enfriamiento por bloqueo", () => {
  const noon = new Date(2026, 11, 12, 12, 0, 0).getTime();
  const base = { sentLastHour: 0, sentLastDay: 0, recentBlocks: [] };
  assert.deepEqual(checkGate(cfg, base, noon), { ok: true });
  assert.equal(checkGate(cfg, { ...base, sentLastHour: cfg.maxPerHour }, noon).ok, false);
  assert.equal(checkGate(cfg, { ...base, sentLastDay: cfg.maxPerDay }, noon).ok, false);

  const night = new Date(2026, 11, 12, 3, 0, 0).getTime();
  const g = checkGate(cfg, base, night);
  assert.ok(!g.ok && new Date(g.retryAt).getHours() === cfg.activeHours.start);

  const blocked = checkGate(cfg, { ...base, recentBlocks: [noon - HOUR] }, noon);
  assert.ok(!blocked.ok && blocked.retryAt === noon - HOUR + cfg.blockCooldownHours * HOUR);

  const two = { ...base, recentBlocks: [noon - HOUR, noon - 2 * HOUR] };
  assert.equal(effectiveLimits(cfg, two).perHour, Math.floor(cfg.maxPerHour / 2));
});

test("nextDelayMs nunca baja del mínimo", () => {
  const rng = seeded(7);
  for (let i = 0; i < 500; i++) assert.ok(nextDelayMs(cfg, rng) >= cfg.minDelaySec * 1000);
});

test("store cuenta comentarios y uso por cuenta", () => {
  const s = new Store(":memory:");
  const now = Date.now();
  s.addComment({ reelId: "R", comboKey: "a,b", text: "@a @b", at: now });
  s.addComment({ reelId: "R", comboKey: "a,c", text: "@a @c", at: now - 2 * HOUR });
  assert.equal(s.sentLastHour(now), 1);
  assert.equal(s.sentLastDay(now), 2);
  assert.equal(s.accountUsage("R").get("a"), 2);
  s.addEvent("block", "x", now);
  assert.equal(s.blocksSince(now - HOUR).length, 1);
  s.close();
});

test("parseReelUrl", () => {
  assert.equal(parseReelUrl("https://www.instagram.com/reel/AbC_1-2/?igsh=x").id, "AbC_1-2");
  assert.equal(parseReelUrl("https://instagram.com/p/XYZ/").id, "XYZ");
  assert.equal(parseReelUrl("https://www.instagram.com/usuario/reel/QQQ/").id, "QQQ");
  assert.throws(() => parseReelUrl("https://example.com/reel/abc"));
});
