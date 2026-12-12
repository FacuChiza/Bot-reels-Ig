import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type EventKind = "block" | "hidden" | "logout";

export interface CommentRow {
  reelId: string;
  comboKey: string;
  text: string;
  at: number;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS comments (
        id INTEGER PRIMARY KEY,
        reel_id TEXT NOT NULL,
        combo_key TEXT NOT NULL,
        text TEXT NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS comments_at ON comments(at);
      CREATE INDEX IF NOT EXISTS comments_reel ON comments(reel_id);
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL,
        detail TEXT NOT NULL,
        at INTEGER NOT NULL
      );
    `);
  }

  addComment(row: CommentRow): void {
    this.db
      .prepare("INSERT INTO comments (reel_id, combo_key, text, at) VALUES (?, ?, ?, ?)")
      .run(row.reelId, row.comboKey, row.text, row.at);
  }

  countSince(since: number): number {
    const r = this.db.prepare("SELECT COUNT(*) AS n FROM comments WHERE at >= ?").get(since);
    return Number(r?.["n"] ?? 0);
  }

  sentLastHour(now: number): number {
    return this.countSince(now - HOUR);
  }

  sentLastDay(now: number): number {
    return this.countSince(now - DAY);
  }

  usedCombos(reelId: string): Set<string> {
    const rows = this.db.prepare("SELECT combo_key FROM comments WHERE reel_id = ?").all(reelId);
    return new Set(rows.map((r) => String(r["combo_key"])));
  }

  /** Cuántas veces se etiquetó cada cuenta en este reel. */
  accountUsage(reelId: string): Map<string, number> {
    const usage = new Map<string, number>();
    for (const key of this.usedCombos(reelId)) {
      for (const a of key.split(",")) usage.set(a, (usage.get(a) ?? 0) + 1);
    }
    return usage;
  }

  recentTexts(reelId: string, limit: number): string[] {
    const rows = this.db
      .prepare("SELECT text FROM comments WHERE reel_id = ? ORDER BY at DESC LIMIT ?")
      .all(reelId, limit);
    return rows.map((r) => String(r["text"]));
  }

  countByReel(): { reelId: string; n: number }[] {
    const rows = this.db.prepare("SELECT reel_id, COUNT(*) AS n FROM comments GROUP BY reel_id ORDER BY n DESC").all();
    return rows.map((r) => ({ reelId: String(r["reel_id"]), n: Number(r["n"]) }));
  }

  addEvent(kind: EventKind, detail: string, at: number): void {
    this.db.prepare("INSERT INTO events (kind, detail, at) VALUES (?, ?, ?)").run(kind, detail, at);
  }

  /** Bloqueos (incluye comentarios ocultos) registrados desde `since`, del más nuevo al más viejo. */
  blocksSince(since: number): number[] {
    const rows = this.db
      .prepare("SELECT at FROM events WHERE kind IN ('block', 'hidden') AND at >= ? ORDER BY at DESC")
      .all(since);
    return rows.map((r) => Number(r["at"]));
  }

  close(): void {
    this.db.close();
  }
}
