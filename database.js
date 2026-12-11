const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'bot.db'));

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    telegram_id TEXT PRIMARY KEY,
    username TEXT,
    role TEXT DEFAULT 'user',
    added_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS scans (
    scan_id TEXT PRIMARY KEY,
    telegram_id TEXT,
    target TEXT,
    result_data TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

module.exports = {
  isWhitelisted: (id) => !!db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(id)),
  addUser: (id, username) => db.prepare('INSERT OR IGNORE INTO users (telegram_id, username) VALUES (?, ?)').run(String(id), username),
  removeUser: (id) => db.prepare('DELETE FROM users WHERE telegram_id = ?').run(String(id)),
  isAdmin: (id, adminId) => String(id) === String(adminId),
  saveScan: (scanId, telegramId, target, resultData) => {
    try {
      db.prepare('INSERT OR REPLACE INTO scans (scan_id, telegram_id, target, result_data) VALUES (?, ?, ?, ?)').run(
        String(scanId), String(telegramId), String(target), JSON.stringify(resultData)
      );
    } catch (e) { console.error('❌ DB Save:', e.message); throw e; }
  },
  getScan: (scanId) => {
    try {
      const row = db.prepare('SELECT * FROM scans WHERE scan_id = ?').get(String(scanId));
      return row && row.result_data ? JSON.parse(row.result_data) : null;
    } catch (e) { return null; }
  },
  getUserStats: (telegramId) => {
    try {
      const scanCount = db.prepare('SELECT COUNT(*) as count FROM scans WHERE telegram_id = ?').get(String(telegramId));
      const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
      return { scans: scanCount ? scanCount.count : 0, user: user || null };
    } catch (e) { return { scans: 0, user: null }; }
  },
  getAllUsers: () => db.prepare('SELECT * FROM users ORDER BY added_at DESC').all()
};