const Database = require('better-sqlite3');
const path = require('path');

// ✅ Support Railway/PaaS dengan persistent volume via env var
// Kalau tidak ada env var, fallback ke folder lokal
const dbPath = process.env.DB_PATH || path.join(__dirname, 'bot.db');
const db = new Database(dbPath);

console.log(`[DATABASE] Menggunakan file: ${dbPath}`);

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
  // ==========================================
  // USER MANAGEMENT
  // ==========================================
  isWhitelisted: (id) => {
    try {
      const row = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(id));
      return !!row;
    } catch (e) {
      console.error('[DB isWhitelisted]', e.message);
      return false;
    }
  },

  addUser: (id, username) => {
    try {
      db.prepare('INSERT OR IGNORE INTO users (telegram_id, username) VALUES (?, ?)').run(
        String(id), 
        String(username || 'NoUsername')
      );
    } catch (e) {
      console.error('[DB addUser]', e.message);
      throw e;
    }
  },

  removeUser: (id) => {
    try {
      db.prepare('DELETE FROM users WHERE telegram_id = ?').run(String(id));
    } catch (e) {
      console.error('[DB removeUser]', e.message);
      throw e;
    }
  },

  isAdmin: (id, adminId) => {
    return String(id) === String(adminId);
  },

  getAllUsers: () => {
    try {
      return db.prepare('SELECT * FROM users ORDER BY added_at DESC').all();
    } catch (e) {
      console.error('[DB getAllUsers]', e.message);
      return [];
    }
  },

  // ==========================================
  // SCAN MANAGEMENT
  // ==========================================
  saveScan: (scanId, telegramId, target, resultData) => {
    try {
      db.prepare('INSERT OR REPLACE INTO scans (scan_id, telegram_id, target, result_data) VALUES (?, ?, ?, ?)').run(
        String(scanId), 
        String(telegramId), 
        String(target), 
        JSON.stringify(resultData)
      );
    } catch (e) {
      console.error('[DB saveScan]', e.message);
      throw e;
    }
  },

  // ==========================================
  // ✅ FIX: getScan sekarang inject telegram_id
  // ==========================================
  getScan: (scanId) => {
    try {
      const row = db.prepare('SELECT * FROM scans WHERE scan_id = ?').get(String(scanId));
      if (!row || !row.result_data) return null;
      
      const data = JSON.parse(row.result_data);
      
      // ✅ FIX KRITIS: Inject telegram_id dari kolom DB
      // Tanpa ini, ownership check di bot.js akan selalu gagal
      // karena data dari JSON.parse() tidak mengandung telegram_id
      data.telegram_id = row.telegram_id;
      
      // Inject juga metadata lain yang mungkin dibutuhkan
      data._saved_at = row.created_at;
      data._saved_target = row.target;
      
      return data;
    } catch (e) {
      console.error('[DB getScan]', e.message);
      return null;
    }
  },

  // ==========================================
  // STATISTICS
  // ==========================================
  getUserStats: (telegramId) => {
    try {
      const scanCount = db.prepare('SELECT COUNT(*) as count FROM scans WHERE telegram_id = ?').get(String(telegramId));
      const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
      return { 
        scans: scanCount ? scanCount.count : 0, 
        user: user || null 
      };
    } catch (e) {
      console.error('[DB getUserStats]', e.message);
      return { scans: 0, user: null };
    }
  },

  // ==========================================
  // MAINTENANCE (Opsional — untuk cleanup)
  // ==========================================
  
  // Hapus scan lama (>X hari)
  cleanupOldScans: (days = 7) => {
    try {
      const result = db.prepare(`DELETE FROM scans WHERE created_at < datetime('now', '-${parseInt(days)} days')`).run();
      if (result.changes > 0) {
        console.log(`[DB cleanup] ${result.changes} scan lama dihapus (>${days} hari)`);
      }
      return result.changes;
    } catch (e) {
      console.error('[DB cleanupOldScans]', e.message);
      return 0;
    }
  },

  // Compact database (jalankan setelah cleanup)
  vacuum: () => {
    try {
      db.exec('VACUUM');
      console.log('[DB] VACUUM selesai');
    } catch (e) {
      console.error('[DB vacuum]', e.message);
    }
  }
};
