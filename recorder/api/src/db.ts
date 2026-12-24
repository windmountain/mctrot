import { existsSync, renameSync, rmSync } from "node:fs";
import Database from "better-sqlite3";
import { SCHEMA, SCHEMA_VERSION } from "./schema.ts";

export type Db = Database.Database;

// What to do when the file holds a different schema version:
// "reset" moves the old file aside and starts empty (before going live);
// "never" refuses to start, so event data can't be wiped by a deploy.
export type ResetPolicy = "reset" | "never";

export type Opened = { db: Db; archived?: string };

function connect(path: string): Db {
  const db = new Database(path);
  // WAL lets /live read while ingest writes.
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  return db;
}

function isEmpty(db: Db): boolean {
  return db.prepare("select count(*) as n from sqlite_schema").pluck().get() === 0;
}

export function openDb(path: string, policy: ResetPolicy = "reset"): Opened {
  let db = connect(path);
  const found = db.pragma("user_version", { simple: true }) as number;
  if (found === SCHEMA_VERSION) return { db };

  let archived: string | undefined;
  if (!isEmpty(db)) {
    db.close();
    if (policy === "never") {
      throw new Error(
        `${path} has schema version ${found}, this code expects ${SCHEMA_VERSION}, ` +
          `and MCTROT_DB_RESET=never. Refusing to start.`,
      );
    }
    if (path !== ":memory:") {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      archived = `${path}.v${found}-${stamp}.bak`;
      renameSync(path, archived);
      for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(path + suffix)) rmSync(path + suffix);
      }
    }
    db = connect(path);
  }

  db.transaction(() => {
    db.exec(SCHEMA);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  })();
  return { db, archived };
}

// The file's schema version, or null if it can't be read yet. Read-only, so
// looking can't create the file or disturb one the API is about to replace.
function peekVersion(path: string): number | null {
  let db: Db | undefined;
  try {
    db = new Database(path, { readonly: true, fileMustExist: true });
    return db.pragma("user_version", { simple: true }) as number;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

// Opens a database another process (the API) sets up, once it's at this
// code's schema version. On a deploy that bumps the version, both services
// start together, and the API needs a moment to replace the old file.
export async function openDbWhenReady(path: string, timeoutMs = 30_000, pollMs = 250): Promise<Db> {
  const deadline = Date.now() + timeoutMs;
  let waiting = false;
  for (;;) {
    const found = peekVersion(path);
    if (found === SCHEMA_VERSION) return openDb(path, "never").db;
    const state = found === null ? "isn't readable" : `has schema version ${found}`;
    if (Date.now() >= deadline) {
      throw new Error(`${path} ${state} after ${timeoutMs} ms; this code expects version ${SCHEMA_VERSION}.`);
    }
    if (!waiting) console.log(`waiting for the API: ${path} ${state}, need version ${SCHEMA_VERSION}`);
    waiting = true;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

export type DbStatus =
  | { ok: true; path: string; sqlite: string; journalMode: string; schemaVersion: number }
  | { ok: false; path: string; error: string };

// A real query, not just "the handle exists": proves the file is readable.
export function dbStatus(db: Db): DbStatus {
  try {
    const sqlite = db.prepare("select sqlite_version()").pluck().get() as string;
    const journalMode = db.pragma("journal_mode", { simple: true }) as string;
    const schemaVersion = db.pragma("user_version", { simple: true }) as number;
    return { ok: true, path: db.name, sqlite, journalMode, schemaVersion };
  } catch (err) {
    return { ok: false, path: db.name, error: String(err) };
  }
}
