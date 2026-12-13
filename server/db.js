import mysql from "mysql2/promise";
import { config } from "./config.js";

export const pool = mysql.createPool({
  ...config.db,
  charset: "utf8mb4",
  timezone: "Z",
  connectionLimit: 10,
  // Safe on this machine only; a remote database should use TLS instead.
  allowPublicKeyRetrieval: ["127.0.0.1", "localhost", "::1"].includes(config.db.host),
});

// `query` uses prepared statements, so values are never spliced into SQL.
export async function query(sql, params = [], conn = pool) {
  const [rows] = await conn.execute(sql, params);
  return rows;
}

export async function transaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

const TABLES = [
  `CREATE TABLE IF NOT EXISTS passkeys (
    id VARCHAR(1400) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    public_key BLOB NOT NULL,
    counter BIGINT UNSIGNED NOT NULL,
    transports VARCHAR(255) NOT NULL DEFAULT '[]',
    name VARCHAR(100) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at DATETIME NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash CHAR(64) CHARACTER SET ascii PRIMARY KEY,
    expires_at DATETIME NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS access_tokens (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    token_hash CHAR(64) CHARACTER SET ascii NOT NULL UNIQUE,
    can_write BOOLEAN NOT NULL DEFAULT FALSE,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at DATETIME NULL
  )`,
  `CREATE TABLE IF NOT EXISTS projects (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,
    archived_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_ci`,
  `CREATE TABLE IF NOT EXISTS folders (
    id INT AUTO_INCREMENT PRIMARY KEY,
    project_id INT NOT NULL,
    parent_id INT NULL,
    name VARCHAR(200) NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (parent_id) REFERENCES folders(id) ON DELETE CASCADE
  ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_ci`,
  // Notes and drawings share a table: [[links]] resolve by title within a
  // project, so titles must be unique across both kinds.
  // content: Markdown for notes, Excalidraw scene JSON for drawings.
  `CREATE TABLE IF NOT EXISTS documents (
    id INT AUTO_INCREMENT PRIMARY KEY,
    project_id INT NOT NULL,
    folder_id INT NULL,
    kind ENUM('note','drawing') NOT NULL,
    title VARCHAR(200) NOT NULL,
    content LONGTEXT NOT NULL,
    preview LONGTEXT NULL,
    drawing_text MEDIUMTEXT NULL,
    version INT NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY title_in_project (project_id, title),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (folder_id) REFERENCES folders(id) ON DELETE SET NULL
  ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_ci`,
  `CREATE TABLE IF NOT EXISTS attachments (
    id CHAR(32) CHARACTER SET ascii PRIMARY KEY,
    project_id INT NOT NULL,
    mime VARCHAR(50) NOT NULL,
    data LONGBLOB NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  )`,
  // author: NULL is the owner, otherwise the name of the AI client.
  // content: compressed; see history.js.
  `CREATE TABLE IF NOT EXISTS document_versions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    document_id INT NOT NULL,
    author VARCHAR(100) NULL,
    message VARCHAR(200) NULL,
    content LONGBLOB NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    saved_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
  ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_ci`,
  `CREATE TABLE IF NOT EXISTS drawing_files (
    document_id INT NOT NULL,
    hash CHAR(64) CHARACTER SET ascii NOT NULL,
    data LONGTEXT NOT NULL,
    PRIMARY KEY (document_id, hash),
    FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
  )`,
];

export async function migrate() {
  for (const sql of TABLES) await pool.query(sql);
  // Added later, and refers to a table created after this one.
  const [main] = await pool.query("SHOW COLUMNS FROM projects LIKE 'main_note_id'");
  if (!main.length)
    await pool.query(`ALTER TABLE projects ADD COLUMN main_note_id INT NULL,
      ADD FOREIGN KEY (main_note_id) REFERENCES documents(id) ON DELETE SET NULL`);
}
