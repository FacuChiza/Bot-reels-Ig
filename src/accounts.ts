import { readFileSync } from "node:fs";

const USERNAME_RE = /^[a-z0-9._]{1,30}$/;

export function parseAccounts(text: string, exclude: string[] = []): string[] {
  const skip = new Set(exclude.filter(Boolean).map((e) => e.toLowerCase()));
  const out = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const name = line.trim().replace(/^@/, "").toLowerCase();
    if (!name || name.startsWith("#")) continue;
    if (!USERNAME_RE.test(name) || name.startsWith(".") || name.endsWith(".")) {
      throw new Error(`Cuenta inválida en la base: "${line.trim()}"`);
    }
    if (!skip.has(name)) out.add(name);
  }
  return [...out];
}

export function loadAccounts(path: string, exclude: string[] = []): string[] {
  return parseAccounts(readFileSync(path, "utf8"), exclude);
}

export type Rng = () => number;

export function comboKey(accounts: readonly string[]): string {
  return [...accounts].sort().join(",");
}

function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = a[i] as T;
    a[i] = a[j] as T;
    a[j] = tmp;
  }
  return a;
}

export interface PickInput {
  accounts: readonly string[];
  size: number;
  usedCombos: ReadonlySet<string>;
  usage: ReadonlyMap<string, number>;
  maxUsesPerAccount: number;
  rng?: Rng;
  attempts?: number;
}

/**
 * Elige `size` cuentas distintas cuya combinación no se usó en este reel,
 * priorizando las menos usadas y respetando el tope de usos por cuenta.
 * Devuelve null si no queda ninguna combinación válida a mano.
 */
export function pickCombo(input: PickInput): string[] | null {
  const rng = input.rng ?? Math.random;
  const attempts = input.attempts ?? 300;
  const available = input.accounts.filter((a) => (input.usage.get(a) ?? 0) < input.maxUsesPerAccount);
  if (available.length < input.size) return null;

  for (let i = 0; i < attempts; i++) {
    // Mezcla y ordena por uso con un poco de ruido: tiende a las menos usadas sin ser determinista.
    const noise = 1 + i / 20;
    const ordered = shuffle(available, rng)
      .map((a) => ({ a, w: (input.usage.get(a) ?? 0) + rng() * noise }))
      .sort((x, y) => x.w - y.w)
      .map((x) => x.a);
    const pick = ordered.slice(0, input.size);
    if (!input.usedCombos.has(comboKey(pick))) return pick;
  }
  return null;
}

export function renderComment(template: string, tags: readonly string[]): string {
  return template.replace("{tags}", tags.map((t) => `@${t}`).join(" ")).trim();
}

/** Elige una plantilla distinta de la última usada, si hay más de una. */
export function pickTemplate(templates: readonly string[], last: string | null, rng: Rng = Math.random): string {
  const pool = templates.length > 1 && last !== null ? templates.filter((t) => t !== last) : templates;
  const t = pool[Math.floor(rng() * pool.length)];
  if (t === undefined) throw new Error("No hay plantillas");
  return t;
}
