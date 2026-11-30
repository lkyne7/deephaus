import { DatabaseSync } from "node:sqlite";
import { APP_SCHEMA } from "../dist/schema.js";

/**
 * An in-memory SQLite replica with the app's tables and the slice of the
 * PowerSync database API the queries use. Like PowerSync, every row an UPDATE
 * touches queues a PATCH, even when no value changed; `crud` lists them with
 * the columns that actually changed.
 */
export function sqliteDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    "CREATE TABLE crud (seq INTEGER PRIMARY KEY, op TEXT, tbl TEXT, row_id TEXT, changed TEXT)",
  );
  for (const table of APP_SCHEMA.tables) {
    const columns = table.columns.map((column) => `"${column.name}"`);
    sqlite.exec(
      `CREATE TABLE "${table.name}" (id TEXT PRIMARY KEY, ${columns.join(", ")})`,
    );
    const diff = table.columns
      .map(
        (column) =>
          `CASE WHEN NEW."${column.name}" IS NOT OLD."${column.name}" THEN '${column.name},' ELSE '' END`,
      )
      .join(" || ");
    sqlite.exec(
      `CREATE TRIGGER "${table.name}_patch" AFTER UPDATE ON "${table.name}" BEGIN
         INSERT INTO crud (op, tbl, row_id, changed) VALUES ('PATCH', '${table.name}', NEW.id, ${diff});
       END`,
    );
  }

  const all = async (sql, params = []) => sqlite.prepare(sql).all(...params);
  const optional = async (sql, params = []) =>
    sqlite.prepare(sql).get(...params) ?? null;
  const execute = async (sql, params = []) => {
    sqlite.prepare(sql).run(...params);
    return { rowsAffected: 0 };
  };
  const context = {
    getAll: all,
    getOptional: optional,
    get: async (sql, params) => {
      const row = await optional(sql, params);
      if (!row) throw new Error("Result set is empty");
      return row;
    },
    execute,
  };
  return {
    ...context,
    sqlite,
    writeTransaction: async (callback) => {
      sqlite.exec("BEGIN");
      try {
        const result = await callback(context);
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    crud: () =>
      sqlite
        .prepare("SELECT op, tbl, row_id, changed FROM crud ORDER BY seq")
        .all()
        .map((row) => ({
          op: row.op,
          table: row.tbl,
          id: row.row_id,
          changed: row.changed.split(",").filter(Boolean),
        })),
    insert(table, row) {
      const keys = Object.keys(row);
      sqlite
        .prepare(
          `INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
        )
        .run(...keys.map((key) => row[key]));
    },
  };
}
