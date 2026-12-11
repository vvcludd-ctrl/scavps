const { Telegraf, Markup } = require('telegraf');
const config = require('./config.json');
const db = require('./database');
const scanner = require('./tools');

const bot = new Telegraf(config.BOT_TOKEN, { handlerTimeout: 300000 });

// ==========================================
// 1. SESSION & ERROR HANDLER
// ✅ FIX BUG 2: Session key pakai chatId_userId (aman untuk private & grup)
// ==========================================
const sessions = new Map();
bot.use((ctx, next) => {
    if (!ctx.from) return next();
    const userId = ctx.from.id;
    const chatId = ctx.chat ? ctx.chat.id : 'private';
    const sessionKey = `${chatId}_${userId}`;
    
    if (!sessions.has(sessionKey)) {
        sessions.set(sessionKey, { isScanning: false, tool: null, toolName: null });
    }
    ctx.session = sessions.get(sessionKey);
    return next();
});

// Helper untuk reset session tool (dipakai di banyak tempat)
function resetToolSession(ctx) {
    ctx.session.tool = null;
    ctx.session.toolName = null;
}

bot.catch((err, ctx) => {
    console.error(`[ERROR] ${ctx.updateType}:`, err.message);
    if (err.description && err.description.includes('message is not modified')) return;
    ctx.reply('⚠️ Terjadi kesalahan sistem. Silakan coba lagi.').catch(() => {});
});

// ==========================================
// 2. MIDDLEWARE WHITELIST
// ==========================================
bot.use(async (ctx, next) => {
    const userId = ctx.from.id;
    const username = ctx.from.username || 'NoUsername';
    if (db.isAdmin(userId, config.ADMIN_ID) && !db.isWhitelisted(userId)) {
        db.addUser(userId, username);
    }
    if (!db.isWhitelisted(userId)) {
        return ctx.reply(`<b>⛔ AKSES DITOLAK</b>\n\nID Telegram Anda: <code>${userId}</code>\n\nSilakan hubungi admin @azurethena untuk didaftarkan.`, { parse_mode: 'HTML' });
    }
    return next();
});

// ==========================================
// 3. UTILITY FUNCTIONS
// ==========================================
const spinnerFrames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function startLoading(ctx, messageId, target, toolName) {
    let frameIndex = 0;
    return setInterval(async () => {
        const spinner = spinnerFrames[frameIndex];
        frameIndex = (frameIndex + 1) % spinnerFrames.length;
        const text = `<b>🔄 MEMINDAI TARGET</b>\n\n` +
                     `<blockquote>${spinner} <b>Target:</b> <code>${target}</code>\n` +
                     `🛠️ <b>Modul:</b> ${toolName}</blockquote>\n\n` +
                     `<i>⏱️ Proses ini memakan waktu 20-180 detik (tergantung modul).</i>\n` +
                     `<i>💡 Anda akan menerima notifikasi jika scan selesai.</i>`;
        try { await ctx.telegram.editMessageText(ctx.chat.id, messageId, null, text, { parse_mode: 'HTML' }); } catch (e) {}
    }, 1000);
}

const escapeHTML = (str) => !str ? '' : String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const truncate = (str, maxLen = 800) => {
    if (!str) return '';
    str = String(str);
    return str.length > maxLen ? str.substring(0, maxLen) + '...' : str;
};

function extractLexicalText(node) {
    if (!node) return '';
    if (node._type === 'text') return node.value || '';
    if (node._type === 'element' && node.name === 'br') return '\n';
    if (node._type === 'element' && node.name === 'p') {
        const inner = (node.children || []).map(extractLexicalText).join('');
        return inner + '\n';
    }
    if (node.children && Array.isArray(node.children)) {
        return node.children.map(extractLexicalText).join('');
    }
    return '';
}

function extractEvidenceText(evidenceData, maxRows = 5) {
    if (!Array.isArray(evidenceData)) return '';
    const lines = [];
    for (const row of evidenceData.slice(0, maxRows)) {
        const parts = [];
        for (const [key, val] of Object.entries(row)) {
            if (val && val.label && val.value !== undefined && val.value !== null) {
                let value = val.value;
                if (typeof value === 'object') {
                    value = extractLexicalText(value).trim();
                }
                parts.push(`<b>${escapeHTML(val.label)}:</b> ${escapeHTML(truncate(value, 200))}`);
            }
        }
        if (parts.length > 0) lines.push(parts.join('\n'));
    }
    if (evidenceData.length > maxRows) {
        lines.push(`<i>... dan ${evidenceData.length - maxRows} data lainnya</i>`);
    }
    return lines.join('\n\n');
}

// ==========================================
// 4. MAIN MENU
// ==========================================
async function showMainMenu(ctx, isEdit = false) {
    const stats = db.getUserStats(ctx.from.id);
    const name = escapeHTML(ctx.from.first_name || 'User');
    
    const text = `🔥 <b>Halo, ${name}</b> 👋\n\n` +
                 `<i>Selamat datang di Pentest Scanner Bot</i>\n\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n` +
                 `📊 <b>Status:</b> 🟢 AKTIF\n` +
                 `🆔 <b>ID:</b> <code>${ctx.from.id}</code>\n` +
                 `📈 <b>Total Scan:</b> ${stats.scans}x\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n\n` +
                 `⚡ <b>MODUL TERSEDIA</b>\n` +
                 `<i>Pilih modul pemindaian di bawah ini:</i>`;

    const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback('🌐 Website Scanner', 'scan_website'), Markup.button.callback('🔍 Whois Lookup', 'scan_whois')],
        [Markup.button.callback('🛡️ Website Recon & WAF', 'scan_recon'), Markup.button.callback('🔒 SSL/TLS Scanner', 'scan_ssl')],
        [Markup.button.callback('🕵️ Subdomain Finder', 'scan_subdomain'), Markup.button.callback('📝 WordPress Scan', 'scan_wp')],
        [Markup.button.callback('📡 Network Utilities', 'network_utils')],
        [Markup.button.callback('👤 Profil Akun', 'profile_menu'), Markup.button.callback('🆘 Support / Bantuan', 'support_menu')],
        [Markup.button.callback('ℹ️ Tentang Bot', 'about_menu')]
    ]);

    if (db.isAdmin(ctx.from.id, config.ADMIN_ID)) {
        keyboard.reply_markup.inline_keyboard.push([Markup.button.callback('🛡️ Admin Panel', 'admin_panel')]);
    }

    if (isEdit) return ctx.editMessageText(text, { parse_mode: 'HTML', ...keyboard }).catch(() => {});
    return ctx.reply(text, { parse_mode: 'HTML', ...keyboard });
}

bot.start((ctx) => {
    if (ctx.session.isScanning) {
        return ctx.reply(`<b>⏳ SCAN SEDANG BERJALAN</b>\n\n` +
                        `<blockquote>🎯 <b>Target:</b> <code>${escapeHTML(ctx.session.currentTarget || '-')}</code>\n` +
                        `🛠️ <b>Tool:</b> ${ctx.session.currentTool || '-'}</blockquote>\n\n` +
                        `<i>Harap tunggu hingga proses selesai sebelum menjalankan perintah lain.</i>`,
                        { parse_mode: 'HTML' });
    }
    resetToolSession(ctx); // ✅ FIX BUG 1
    showMainMenu(ctx, false);
});

bot.action('menu_utama', (ctx) => {
    if (ctx.session.isScanning) return ctx.answerCbQuery('⏳ Scan sedang berjalan. Mohon tunggu.', { show_alert: true });
    resetToolSession(ctx); // ✅ FIX BUG 1: Bersihkan session saat kembali ke menu utama
    showMainMenu(ctx, true);
    ctx.answerCbQuery();
});

// ==========================================
// 4B. NETWORK UTILITIES MENU
// ==========================================
bot.action('network_utils', (ctx) => {
    // ✅ FIX BUG 1: Bersihkan session saat kembali ke Network Utilities
    resetToolSession(ctx);
    
    const text = `📡 <b>NETWORK UTILITIES</b>\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n\n` +
                 `<i>Modul khusus untuk analisis jaringan dan OSINT.</i>\n\n` +
                 `<b>Modul Tersedia:</b>\n` +
                 `├ 📡 <b>ICMP Ping</b> — Cek reachability host\n` +
                 `└ 🏢 <b>Domain Finder</b> — Petakan aset digital perusahaan\n\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n` +
                 `⚠️ <b>PERHATIAN:</b>\n` +
                 `<i>Modul di sini memiliki fungsi khusus yang memerlukan\n` +
                 `tanggung jawab lebih. Baca disclaimer tiap modul.</i>`;
    
    const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback('📡 ICMP Ping', 'scan_icmp')],
        [Markup.button.callback('🏢 Domain Finder ⚠️', 'scan_domainfinder')],
        [Markup.button.callback('🔙 Kembali ke Menu', 'menu_utama')]
    ]);
    
    ctx.editMessageText(text, { parse_mode: 'HTML', ...keyboard }).catch(() => {});
    ctx.answerCbQuery();
});

// ==========================================
// 5. PROFILE, SUPPORT, ABOUT
// ==========================================
bot.action('profile_menu', (ctx) => {
    // ✅ FIX BUG 1: Bersihkan session saat navigasi
    resetToolSession(ctx);
    
    const user = ctx.from;
    const stats = db.getUserStats(user.id);
    const regDate = stats.user && stats.user.added_at ? new Date(stats.user.added_at + 'Z').toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) : 'N/A';
    
    const text = `👤 <b>PROFIL AKUN</b>\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n\n` +
                 `├ 🆔 <b>ID:</b> <code>${user.id}</code>\n` +
                 `├ 🔖 <b>Username:</b> @${escapeHTML(user.username || 'N/A')}\n` +
                 `├ 📛 <b>Nama:</b> ${escapeHTML(user.first_name || 'User')}\n` +
                 `├ 📊 <b>Status:</b> 🟢 AKTIF\n` +
                 `├ 📈 <b>Total Scan:</b> ${stats.scans}x\n` +
                 `└ 📅 <b>Terdaftar:</b> ${regDate}\n\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n` +
                 `💡 <i>Gunakan bot dengan bijak dan bertanggung jawab.</i>`;

    ctx.editMessageText(text, {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([[Markup.button.callback('🔙 Kembali ke Menu', 'menu_utama')]])
    }).catch(() => {});
    ctx.answerCbQuery();
});

bot.action('support_menu', (ctx) => {
    resetToolSession(ctx);
    
    const text = `🆘 <b>SUPPORT / BANTUAN</b>\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n\n` +
                 `Butuh bantuan? Hubungi admin:\n\n` +
                 `├ 👤 <b>Admin:</b> @azurethena\n` +
                 `├ 📢 <b>Channel:</b> @ddosrevv\n` +
                 `└ ⏰ <b>Jam Operasional:</b> 08.00 - 22.00 WIB\n\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n` +
                 `💡 <i>Sertakan ID Telegram Anda saat menghubungi admin.</i>\n\n` +
                 `🆔 <b>ID Anda:</b> <code>${ctx.from.id}</code>`;
                 
    ctx.editMessageText(text, {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([[Markup.button.callback('🔙 Kembali ke Menu', 'menu_utama')]])
    }).catch(() => {});
    ctx.answerCbQuery();
});

bot.action('about_menu', (ctx) => {
    resetToolSession(ctx);
    
    const text = `ℹ️ <b>TENTANG BOT</b>\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n\n` +
                 `Bot ini dikembangkan sebagai alat bantu untuk\n` +
                 `melakukan pemindaian keamanan secara otomatis\n` +
                 `menggunakan engine Pentest-Tools.\n\n` +
                 `⚙️ <b>Fitur:</b>\n` +
                 `├ 🔍 8 Modul pemindaian\n` +
                 `├ 📄 Ekspor PDF, JSON, TXT\n` +
                 `├ 🎨 UI Interaktif & Modern\n` +
                 `└ ⚡ Respon Cepat\n\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n` +
                 `⚠️ <b>Disclaimer:</b>\n` +
                 `<i>Gunakan hanya untuk target yang Anda\n` +
                 `memiliki izin resmi. Penyalahgunaan adalah\n` +
                 `tanggung jawab pengguna.</i>`;
                 
    ctx.editMessageText(text, {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([[Markup.button.callback('🔙 Kembali ke Menu', 'menu_utama')]])
    }).catch(() => {});
    ctx.answerCbQuery();
});

// ==========================================
// 6. ADMIN PANEL
// ==========================================
bot.action('admin_panel', (ctx) => {
    if (!db.isAdmin(ctx.from.id, config.ADMIN_ID)) return ctx.answerCbQuery('Akses ditolak.');
    resetToolSession(ctx);
    
    const users = db.getAllUsers();
    const text = `🛡️ <b>ADMIN PANEL</b>\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n\n` +
                 `📊 <b>Statistik:</b>\n` +
                 `├ 👥 Total User: ${users.length}\n` +
                 `└ 🆔 Admin ID: <code>${config.ADMIN_ID}</code>\n\n` +
                 `━━━━━━━━━━━━━━━━━━━━━\n\n` +
                 `📋 <b>Command Tersedia:</b>\n` +
                 `<code>/adduser &lt;ID&gt;</code> - Tambah user\n` +
                 `<code>/removeuser &lt;ID&gt;</code> - Hapus user\n` +
                 `<code>/listusers</code> - Lihat semua user`;
                 
    ctx.editMessageText(text, {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([
            [Markup.button.callback('📋 List Users', 'admin_listusers')],
            [Markup.button.callback('🔙 Kembali ke Menu', 'menu_utama')]
        ])
    }).catch(() => {});
    ctx.answerCbQuery();
});

bot.action('admin_listusers', (ctx) => {
    if (!db.isAdmin(ctx.from.id, config.ADMIN_ID)) return ctx.answerCbQuery('Akses ditolak.');
    const users = db.getAllUsers();
    if (users.length === 0) return ctx.editMessageText('📋 Belum ada user terdaftar.', { ...Markup.inlineKeyboard([[Markup.button.callback('🔙 Kembali', 'admin_panel')]]) });
    
    let list = `📋 <b>DAFTAR USER (${users.length})</b>\n━━━━━━━━━━━━━━━━━━━━━\n\n`;
    users.slice(0, 20).forEach((u, i) => {
        list += `${i + 1}. <code>${u.telegram_id}</code> - @${escapeHTML(u.username || 'N/A')}\n`;
    });
    if (users.length > 20) list += `\n<i>... dan ${users.length - 20} user lainnya</i>`;
    
    ctx.editMessageText(list, {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([[Markup.button.callback('🔙 Kembali', 'admin_panel')]])
    }).catch(() => {});
    ctx.answerCbQuery();
});

bot.command('adduser', (ctx) => {
    if (!db.isAdmin(ctx.from.id, config.ADMIN_ID)) return;
    const args = ctx.message.text.split(' ');
    if (args.length < 2) return ctx.reply('Format: <code>/adduser &lt;ID_TELEGRAM&gt;</code>', { parse_mode: 'HTML' });
    db.addUser(args[1], 'AddedByAdmin');
    ctx.reply(`✅ User <code>${args[1]}</code> berhasil ditambahkan.`, { parse_mode: 'HTML' });
});

bot.command('removeuser', (ctx) => {
    if (!db.isAdmin(ctx.from.id, config.ADMIN_ID)) return;
    const args = ctx.message.text.split(' ');
    if (args.length < 2) return ctx.reply('Format: <code>/removeuser &lt;ID_TELEGRAM&gt;</code>', { parse_mode: 'HTML' });
    if (args[1] === String(config.ADMIN_ID)) return ctx.reply('❌ Tidak bisa menghapus Admin!');
    db.removeUser(args[1]);
    ctx.reply(`✅ User <code>${args[1]}</code> berhasil dihapus.`, { parse_mode: 'HTML' });
});

bot.command('listusers', (ctx) => {
    if (!db.isAdmin(ctx.from.id, config.ADMIN_ID)) return;
    const users = db.getAllUsers();
    let list = `📋 <b>DAFTAR USER (${users.length})</b>\n\n`;
    users.forEach((u, i) => { list += `${i + 1}. <code>${u.telegram_id}</code> - @${escapeHTML(u.username || 'N/A')}\n`; });
    ctx.reply(list, { parse_mode: 'HTML' });
});

bot.command('id', (ctx) => {
    ctx.reply(`🆔 <b>ID Telegram Anda</b>\n<code>${ctx.from.id}</code>\n\nUsername: @${escapeHTML(ctx.from.username || 'N/A')}`, { parse_mode: 'HTML' });
});

// ==========================================
// 7. TOOL CONFIG & RICH INFO
// ==========================================
const toolConfig = {
    scan_website: {
        key: 'website-scanner', name: 'Website Scanner', emoji: '🌐', target: 'URL Website',
        about: 'Website Scanner adalah alat pemindaian komprehensif yang menganalisis kerentanan umum pada sebuah website. Menggunakan engine canggih untuk mendeteksi celah keamanan yang sering dieksploitasi oleh attacker.',
        checks: ['Kerentanan versi PHP/CMS', 'Missing security headers', 'Insecure cookie settings', 'Server software disclosure', 'Email address exposure', 'Security.txt file'],
        example: 'https://domainanda.com',
        benefit: 'Deteksi dini kerentanan umum sebelum attacker memanfaatkannya.'
    },
    scan_whois: {
        key: 'whois', name: 'Whois Lookup', emoji: '🔍', target: 'Domain / IP',
        about: 'Whois adalah protokol query untuk mencari informasi kepemilikan dan registrasi sebuah domain atau alamat IP. Sangat berguna untuk investigasi dan OSINT.',
        checks: ['Nama pemilik / registrant', 'Organisasi & alamat', 'Email & nomor telepon kontak', 'Tanggal registrasi & kadaluarsa', 'Name server (DNS)', 'Status domain'],
        example: 'domainanda.com atau 192.168.1.1',
        benefit: 'Ketahui siapa pemilik di balik sebuah domain atau alamat IP.'
    },
    scan_recon: {
        key: 'website-recon', name: 'Website Recon & WAF', emoji: '🛡️', target: 'URL Website',
        about: 'Memindai teknologi website DAN mendeteksi Web Application Firewall (WAF) dalam satu kali scan. Sangat berguna untuk OSINT dan profiling target.',
        checks: ['Deteksi keberadaan WAF', 'Identifikasi vendor WAF (Cloudflare, dll)', 'Fingerprint OS & Server (Nginx, Apache)', 'Deteksi Framework (Laravel, React)', 'Screenshot website otomatis'],
        example: 'https://domainanda.com',
        benefit: 'Dapatkan profil lengkap target: WAF + Tech Stack sekaligus.'
    },
    scan_ssl: {
        key: 'ssl-tls', name: 'SSL/TLS Scanner', emoji: '🔒', target: 'Domain',
        about: 'SSL/TLS Scanner memeriksa konfigurasi keamanan sertifikat SSL/TLS pada port 443. Memastikan enkripsi berjalan dengan baik dan tidak ada celah kriptografi.',
        checks: ['Validitas sertifikat SSL', 'Protokol yang didukung (TLS 1.0/1.1/1.2/1.3)', 'Cipher suite yang lemah', 'Heartbleed vulnerability', 'POODLE & BEAST attack', 'HSTS configuration'],
        example: 'domainanda.com',
        benefit: 'Pastikan komunikasi data website terenkripsi dengan aman.'
    },
    scan_subdomain: {
        key: 'subdomain-finder', name: 'Subdomain Finder', emoji: '🕵️', target: 'Domain',
        about: 'Subdomain Finder mencari daftar subdomain aktif dari sebuah domain utama. Subdomain sering menjadi pintu masuk lemah karena kurangnya perhatian keamanan.',
        checks: ['Enumerasi subdomain aktif', 'Deteksi wildcard DNS', 'IP address tiap subdomain', 'Web details (jika tersedia)', 'Server-side info'],
        example: 'domainanda.com',
        benefit: 'Temukan aset digital yang mungkin terlewat dari pengawasan.'
    },
    scan_wp: {
        key: 'wordpress-scanner', name: 'WordPress Scanner', emoji: '📝', target: 'URL WordPress',
        about: 'WordPress Scanner adalah alat khusus (mirip WPScan) untuk memindai kerentanan pada situs berbasis CMS WordPress. WordPress digunakan oleh 43% website dunia.',
        checks: ['Deteksi versi WordPress', 'Plugin & theme terpasang', 'File readme & license terbuka', 'User enumeration', 'Kerentanan plugin (CVE)', 'Konfigurasi XML-RPC'],
        example: 'https://domainanda.com',
        benefit: 'Deteksi plugin/themes usang yang rentan dieksploitasi.'
    },
    scan_icmp: {
        key: 'icmp-ping', name: 'ICMP Ping', emoji: '📡', target: 'Hostname / IP Address',
        about: 'ICMP Ping digunakan untuk memeriksa apakah sebuah host atau server dapat dijangkau (reachable) dari jaringan publik. Berguna untuk troubleshooting konektivitas jaringan.',
        checks: ['Status reachability host', 'RTT (Round Trip Time) latency', 'Packet loss percentage', 'IP address resolution'],
        example: '8.8.8.8 atau google.com',
        benefit: 'Ketahui apakah server target hidup dan terhubung ke internet.'
    },
    scan_domainfinder: {
        key: 'domain-finder', name: 'Domain Finder', emoji: '🏢', target: 'Domain Utama Perusahaan',
        about: 'Domain Finder mencari SEMUA domain yang dimiliki oleh sebuah perusahaan berdasarkan reverse WHOIS dan OSINT. Tool ini memetakan seluruh aset digital perusahaan.',
        checks: ['Reverse WHOIS lookup', 'Organization mapping', 'Domain portfolio discovery', 'Subsidiary identification'],
        example: 'telkom.co.id',
        benefit: 'Petakan seluruh aset digital perusahaan (audit resmi).',
        warning: true
    }
};

// ==========================================
// 8. TOOL CLICK HANDLER (DENGAN WARNING)
// ==========================================
Object.keys(toolConfig).forEach(action => {
    bot.action(action, async (ctx) => {
        if (ctx.session.isScanning) return ctx.answerCbQuery('⏳ Scan sedang berjalan.', { show_alert: true });
        const t = toolConfig[action];
        
        // Reset tool session terlebih dahulu (mencegah state nyangkut dari tool sebelumnya)
        resetToolSession(ctx);
        
        // JANGAN set session kalau tool punya warning (butuh konfirmasi dulu)
        if (!t.warning) {
            ctx.session.tool = t.key;
            ctx.session.toolName = t.name;
        }
        
        const checksList = t.checks.map((c) => `├ ✅ ${c}`).join('\n');
        
        let text = `${t.emoji} <b>${t.name.toUpperCase()}</b>\n` +
                   `━━━━━━━━━━━━━━━━━━━━━\n\n` +
                   `📖 <b>DESKRIPSI</b>\n` +
                   `<blockquote>${t.about}</blockquote>\n\n` +
                   `🔍 <b>YANG AKAN DIPERIKSA</b>\n` +
                   `<blockquote>${checksList}</blockquote>\n\n` +
                   `💡 <b>MANFAAT</b>\n` +
                   `<i>${t.benefit}</i>\n\n` +
                   `━━━━━━━━━━━━━━━━━━━━━\n` +
                   `🎯 <b>FORMAT TARGET:</b> ${t.target}\n` +
                   `📌 <b>CONTOH:</b> <code>${t.example}</code>\n\n`;
        
        if (t.warning) {
            text += `🚨 <b>PERINGATAN HUKUM</b> 🚨\n` +
                    `<blockquote>Tool ini mencari SEMUA domain milik sebuah perusahaan.\n\n` +
                    `⚠️ <b>PENTING:</b> Masukkan <b>DOMAIN UTAMA</b> perusahaan (contoh: <code>telkom.co.id</code>), BUKAN nama perusahaan (seperti "PT Telkom").\n\n` +
                    `✅ <b>DIPERBOLEHKAN:</b>\n` +
                    `├ Domain perusahaan Anda sendiri\n` +
                    `├ Riset resmi dengan izin tertulis\n` +
                    `└ Audit keamanan yang sah\n\n` +
                    `❌ <b>DILARANG:</b>\n` +
                    `├ Recon perusahaan lain tanpa izin\n` +
                    `├ Persiapan serangan siber\n` +
                    `└ Doxxing / pengumpulan data ilegal\n\n` +
                    `⚖️ Penyalahgunaan dapat melanggar\n` +
                    `UU ITE Pasal 30 & 32.</blockquote>\n\n` +
                    `<b>Apakah Anda memahami dan memiliki izin?</b>`;
            
            await ctx.editMessageText(text, {
                parse_mode: 'HTML',
                ...Markup.inlineKeyboard([
                    [Markup.button.callback('✅ Ya, Saya Paham & Lanjutkan', `confirm_${action}`)],
                    [Markup.button.callback('❌ Batal', 'network_utils')]
                ])
            }).catch(() => {});
        } else {
            text += `<i>Silakan kirimkan target Anda sekarang.</i>`;
            const backTarget = ['scan_icmp', 'scan_domainfinder'].includes(action) ? 'network_utils' : 'menu_utama';
            await ctx.editMessageText(text, {
                parse_mode: 'HTML',
                ...Markup.inlineKeyboard([[Markup.button.callback('❌ Batalkan', backTarget)]])
            }).catch(() => {});
        }
        ctx.answerCbQuery();
    });
});

// Handler konfirmasi untuk tool dengan warning
bot.action(/^confirm_(.+)$/, async (ctx) => {
    const action = ctx.match[1];
    const t = toolConfig[action];
    if (!t || !t.warning) return ctx.answerCbQuery('❌ Invalid action.', { show_alert: true });
    
    ctx.session.tool = t.key;
    ctx.session.toolName = t.name;
    
    // Audit log untuk domain-finder
    if (t.key === 'domain-finder') {
        const auditTime = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
        console.log(`[AUDIT DOMAIN-FINDER] User ${ctx.from.id} (@${ctx.from.username || 'N/A'}) confirmed at ${auditTime}`);
        
        try {
            await bot.telegram.sendMessage(config.ADMIN_ID,
                `⚠️ <b>DOMAIN FINDER DIGUNAKAN</b>\n\n` +
                `👤 <b>User:</b> @${ctx.from.username || 'N/A'}\n` +
                `🆔 <b>ID:</b> <code>${ctx.from.id}</code>\n` +
                `📛 <b>Nama:</b> ${escapeHTML(ctx.from.first_name || 'User')}\n` +
                `⏰ <b>Waktu:</b> ${auditTime}\n\n` +
                `<i>User sudah konfirmasi izin. Menunggu input target.</i>`,
                { parse_mode: 'HTML' }
            );
        } catch (e) { console.warn('Gagal notif admin:', e.message); }
    }
    
    const text = `✅ <b>Konfirmasi Diterima</b>\n\n` +
                 `🛠️ <b>Modul:</b> ${t.name}\n` +
                 `🎯 <b>Format Target:</b> ${t.target}\n` +
                 `📌 <b>Contoh:</b> <code>${t.example}</code>\n\n` +
                 `<i>Silakan kirimkan DOMAIN UTAMA target Anda sekarang.</i>\n\n` +
                 `⚖️ <b>Ingat:</b> Anda bertanggung jawab penuh atas penggunaan tool ini.`;
    
    await ctx.editMessageText(text, {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([[Markup.button.callback('❌ Batalkan', 'network_utils')]])
    }).catch(() => {});
    ctx.answerCbQuery();
});

// ==========================================
// 9. SCAN PROCESS (BACKGROUND + ANTREAN)
// ==========================================
const MAX_CONCURRENT = 3;
let running = 0;
const waiting = [];

const acquire = () => new Promise(resolve => {
    if (running < MAX_CONCURRENT) { running++; resolve(); }
    else waiting.push(resolve);
});
const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running--;
};

const RAW_TOOLS = ['whois', 'icmp-ping'];

function buildSummaryText(data) {
    const isRawTool = RAW_TOOLS.includes(data.tool.key);
    const hasStructure = typeof data.findingsCount === 'number';
    const total = hasStructure ? data.findingsCount : 0;
    const count = data.severityCounts || { critical: 0, high: 0, medium: 0, low: 0, info: 0 };

    let text = `✅ <b>PEMINDAIAN SELESAI</b>\n\n`;
    text += `━━━━━━━━━━━━━━━━━━━━━\n`;
    text += `🎯 <b>Target:</b> <code>${escapeHTML(data.target.resolved)}</code>\n`;
    text += `🛠️ <b>Modul:</b> ${escapeHTML(data.tool.title)}\n`;
    text += `⏱️ <b>Durasi:</b> ${data.scanInfo.duration} detik\n`;
    text += `🆔 <b>Scan ID:</b> <code>${data.scanId}</code>\n`;
    text += `━━━━━━━━━━━━━━━━━━━━━\n\n`;

    if (isRawTool) {
        const raw = Array.isArray(data.rawOutput) ? data.rawOutput.join('\n') : String(data.rawOutput || '');
        text += `📋 <b>HASIL</b>\n<blockquote>`;
        text += raw ? escapeHTML(truncate(raw, 700)) : 'Tidak ada data yang dikembalikan.';
        text += `</blockquote>`;
    } else if (data.tool.key === 'domain-finder') {
        if (total === 0) {
            // ✅ FIX BUG 4: Pesan lebih netral & tidak misleading
            text += `📊 <b>HASIL PENCARIAN</b>\n` +
                    `<blockquote>ℹ️ Tidak ada domain tambahan ditemukan.\n\n` +
                    `<b>Kemungkinan penyebab:</b>\n` +
                    `├ Akun Guest dibatasi (Light Scan hanya cek SSL Certificate)\n` +
                    `├ Perusahaan memang hanya punya 1 domain\n` +
                    `└ Domain tidak terdaftar di reverse WHOIS\n\n` +
                    `<i>Untuk hasil lebih akurat, diperlukan akun Premium (Deep Scan).</i></blockquote>`;
        } else {
            let listDomain = '';
            data.findings.slice(0, 10).forEach((f, i) => {
                listDomain += `${i + 1}. <code>${escapeHTML(f.name)}</code>\n`;
                if (f.company && f.company !== 'Unknown Company') listDomain += `   └ 🏢 ${escapeHTML(truncate(f.company, 50))}\n`;
            });
            if (total > 10) listDomain += `\n<i>... dan ${total - 10} domain lainnya (download JSON untuk lengkap)</i>`;
            
            text += `📊 <b>DOMAIN DITEMUKAN</b>\n<blockquote>🏢 Total: <b>${total}</b> domain\n\n${listDomain}</blockquote>`;
        }
    } else if (!hasStructure) {
        text += `📊 <b>HASIL</b>\n<blockquote>ℹ️ Modul ini tidak menghasilkan daftar temuan kerentanan.\nLihat data lengkap di <b>Raw JSON</b>.</blockquote>`;
    } else if (total === 0) {
        text += `📊 <b>HASIL ANALISIS</b>\n<blockquote>Tidak ada temuan yang dilaporkan oleh modul ini.\n<i>Ini bukan jaminan bahwa target bebas dari kerentanan.</i></blockquote>`;
    } else {
        text += `📊 <b>RINGKASAN KERENTANAN</b>\n<blockquote>`;
        text += `🚨 Critical : <b>${count.critical}</b>\n`;
        text += `🔴 High     : <b>${count.high}</b>\n`;
        text += `🟠 Medium   : <b>${count.medium}</b>\n`;
        text += `🟡 Low      : <b>${count.low}</b>\n`;
        text += `🔵 Info     : <b>${count.info}</b>`;
        text += `</blockquote>`;
    }
    return text + `\n\n<i>Silakan pilih tindakan di bawah ini:</i>`;
}

function buildSummaryButtons(data) {
    const isRawTool = RAW_TOOLS.includes(data.tool.key);
    const total = typeof data.findingsCount === 'number' ? data.findingsCount : 0;
    const buttons = [];
    if (total > 0) buttons.push([Markup.button.callback('📄 Lihat Detail Temuan', `find_0_${data.scanId}`)]);
    const dlRow = [];
    if (!isRawTool) dlRow.push(Markup.button.callback('📥 Laporan PDF', `dl_pdf_${data.scanId}`));
    dlRow.push(Markup.button.callback('📦 Raw JSON', `dl_json_${data.scanId}`));
    buttons.push(dlRow);
    if (isRawTool) buttons.push([Markup.button.callback('📝 Raw Text (TXT)', `dl_txt_${data.scanId}`)]);
    buttons.push([Markup.button.callback('🔙 Menu Utama', 'menu_utama')]);
    return Markup.inlineKeyboard(buttons);
}

async function runScan(ctx, initMsg, target, toolKey, toolName, isRawTool) {
    let loadingInterval = null;
    try {
        if (running >= MAX_CONCURRENT) {
            await ctx.telegram.editMessageText(ctx.chat.id, initMsg.message_id, null,
                `⏳ <b>ANTRE</b>\n\n<i>Semua mesin pemindai sedang dipakai. Scan Anda akan mulai otomatis.</i>`,
                { parse_mode: 'HTML' }).catch(() => {});
        }
        await acquire();
        loadingInterval = startLoading(ctx, initMsg.message_id, escapeHTML(target), toolName);

        let result;
        try {
            result = await scanner.scan(target, { tool: toolKey, savePdf: !isRawTool });
        } finally {
            release();
        }
        clearInterval(loadingInterval);
        db.saveScan(result.scanId, ctx.from.id, target, result);

        await ctx.telegram.editMessageText(ctx.chat.id, initMsg.message_id, null,
            buildSummaryText(result),
            { parse_mode: 'HTML', ...buildSummaryButtons(result) }
        ).catch(() => {});

    } catch (err) {
        clearInterval(loadingInterval);
        let errorMsg = `<b>❌ PEMINDAIAN GAGAL</b>\n\n`;
        if (err.message.includes('limit') || err.message.includes('quota')) {
            errorMsg += `<blockquote>Batas kuota harian telah habis. Silakan coba lagi besok.</blockquote>`;
        } else {
            errorMsg += `<blockquote><i>${escapeHTML(err.message)}</i></blockquote>`;
        }
        await ctx.telegram.editMessageText(ctx.chat.id, initMsg.message_id, null, errorMsg, {
            parse_mode: 'HTML', ...Markup.inlineKeyboard([[Markup.button.callback('🔙 Kembali ke Menu', 'menu_utama')]])
        }).catch(() => {});
    } finally {
        clearInterval(loadingInterval);
        ctx.session.isScanning = false;
        ctx.session.currentTarget = null;
        ctx.session.currentTool = null;
    }
}

bot.on('text', async (ctx) => {
    if (ctx.message.text.startsWith('/')) return;
    if (ctx.session.isScanning) {
        return ctx.reply('⏳ Anda masih memiliki scan yang sedang berjalan. Harap tunggu hingga selesai.');
    }
    if (!ctx.session.tool) {
        return ctx.reply('❓ Silakan pilih modul pemindaian melalui menu /start');
    }

    const target = ctx.message.text.trim();
    const toolKey = ctx.session.tool;
    const toolName = ctx.session.toolName;
    const isRawTool = RAW_TOOLS.includes(toolKey);

    // ✅ FIX BUG 1: Reset tool session segera setelah diambil
    ctx.session.tool = null;
    ctx.session.isScanning = true;
    ctx.session.currentTarget = target;
    ctx.session.currentTool = toolName;

    const initMsg = await ctx.reply('Menyiapkan mesin pemindai...');

    runScan(ctx, initMsg, target, toolKey, toolName, isRawTool)
        .catch(e => console.error('[runScan]', e.message));
});

// ==========================================
// 10. FINDING DETAIL
// ==========================================
bot.action(/find_(\d+)_(\d+)/, async (ctx) => {
    const index = parseInt(ctx.match[1]);
    const scanId = ctx.match[2];
    const data = db.getScan(scanId);

    if (!data || !data.findings || data.findings.length === 0) {
        return ctx.answerCbQuery('Data temuan tidak ditemukan.', { show_alert: true });
    }

    // ✅ FIX BUG 3: Bounds check index
    if (index < 0 || index >= data.findings.length) {
        return ctx.answerCbQuery('❌ Index temuan tidak valid. Silakan refresh dari Ringkasan.', { show_alert: true });
    }

    const f = data.findings[index];
    if (!f) {
        return ctx.answerCbQuery('❌ Data temuan kosong. Silakan refresh.', { show_alert: true });
    }
    
    // Handle jika ini adalah hasil Domain Finder
    if (data.tool.key === 'domain-finder') {
        let text = `🏢 <b>DETAIL DOMAIN #${index + 1}</b>\n`;
        text += `━━━━━━━━━━━━━━━━━━━━━\n\n`;
        text += `🌐 <b>Domain:</b> <code>${escapeHTML(f.name)}</code>\n`;
        if (f.company && f.company !== 'Unknown Company') text += `🏛️ <b>Company:</b> ${escapeHTML(f.company)}\n`;
        if (f.email) text += `📧 <b>Email:</b> <code>${escapeHTML(f.email)}</code>\n`;
        if (f.certainty) text += `🎯 <b>Certainty:</b> ${f.certainty}\n`;
        if (f.sources) text += `🔍 <b>Sources:</b> ${escapeHTML(f.sources)}\n`;
        
        const navRow = [];
        if (index > 0) navRow.push(Markup.button.callback('⬅️ Prev', `find_${index - 1}_${scanId}`));
        navRow.push(Markup.button.callback(`${index + 1}/${data.findings.length}`, 'noop'));
        if (index < data.findings.length - 1) navRow.push(Markup.button.callback('Next ➡️', `find_${index + 1}_${scanId}`));
        
        await ctx.editMessageText(text, { 
            parse_mode: 'HTML', 
            ...Markup.inlineKeyboard([
                navRow,
                [Markup.button.callback('🔙 Kembali ke Ringkasan', `back_summary_${scanId}`)]
            ]) 
        }).catch(() => {});
        return ctx.answerCbQuery();
    }

    const riskLabel = { high: 'HIGH', medium: 'MEDIUM', low: 'LOW', info: 'INFO', critical: 'CRITICAL' }[f.riskLevel] || 'UNKNOWN';
    const riskEmoji = { high: '🔴', medium: '🟠', low: '🟡', info: '🔵', critical: '🚨' }[f.riskLevel] || '⚪';
    
    let text = `${riskEmoji} <b>DETAIL TEMUAN #${index + 1}</b>\n`;
    text += `━━━━━━━━━━━━━━━━━━━━━\n`;
    text += `📛 <b>${escapeHTML(f.name)}</b>\n`;
    text += `━━━━━━━━━━━━━━━━━━━━━\n\n`;
    
    text += `<b>📊 INFORMASI TEMUAN</b>\n<blockquote>`;
    text += `⚠️ <b>Risk Level:</b> ${riskLabel}\n`;
    text += `🔌 <b>Port:</b> ${f.port || 'N/A'}\n`;
    if (f.cvss) text += `📈 <b>CVSS Score:</b> <code>${f.cvss}</code>\n`;
    if (f.cwe) text += `🔍 <b>CWE:</b> <code>${f.cwe}</code>\n`;
    if (f.epss) text += `📉 <b>EPSS Score:</b> <code>${f.epss}</code>\n`;
    if (f.cves) text += `🆔 <b>CVE:</b> ${f.cves.map(c => `<code>${c}</code>`).join(', ')}`;
    text += `</blockquote>\n\n`;
    
    if (f.description) {
        text += `<b>📝 DESKRIPSI</b>\n<i>${escapeHTML(truncate(f.description, 600))}</i>\n\n`;
    }
    
    if (f.riskExplanation) {
        text += `<b>⚠️ RISIKO</b>\n<i>${escapeHTML(truncate(f.riskExplanation, 500))}</i>\n\n`;
    }
    
    if (f.recommendation) {
        text += `<b>💡 REKOMENDASI</b>\n${escapeHTML(truncate(f.recommendation, 600))}\n`;
    }

    const buttons = [];
    if (f.requestResponseUrl) {
        buttons.push([Markup.button.url('🖥️ Raw Request/Response', f.requestResponseUrl)]);
    }
    
    buttons.push([Markup.button.callback('📄 Detail Lengkap (Evidence & Refs)', `full_${index}_${scanId}`)]);

    const navRow = [];
    if (index > 0) navRow.push(Markup.button.callback('⬅️ Prev', `find_${index - 1}_${scanId}`));
    navRow.push(Markup.button.callback(`${index + 1}/${data.findings.length}`, 'noop'));
    if (index < data.findings.length - 1) navRow.push(Markup.button.callback('Next ➡️', `find_${index + 1}_${scanId}`));
    buttons.push(navRow);
    
    buttons.push([Markup.button.callback('🔙 Kembali ke Ringkasan', `back_summary_${scanId}`)]);

    await ctx.editMessageText(text, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) }).catch(() => {});
    ctx.answerCbQuery();
});

// ==========================================
// 11. FULL DETAIL
// ==========================================
bot.action(/full_(\d+)_(\d+)/, async (ctx) => {
    const index = parseInt(ctx.match[1]);
    const scanId = ctx.match[2];
    const data = db.getScan(scanId);
    if (!data) return ctx.answerCbQuery('Data tidak ditemukan.');

    // ✅ FIX BUG 3: Bounds check
    if (!data.findings || index < 0 || index >= data.findings.length) {
        return ctx.answerCbQuery('❌ Data temuan tidak valid.', { show_alert: true });
    }

    const f = data.findings[index];
    if (!f) return ctx.answerCbQuery('❌ Data temuan kosong.', { show_alert: true });

    ctx.answerCbQuery('⏳ Menyiapkan detail lengkap...');

    let full = `<b>📄 DETAIL LENGKAP #${index + 1}</b>\n`;
    full += `<b>${escapeHTML(f.name)}</b>\n\n`;
    
    if (f.evidenceData && Array.isArray(f.evidenceData)) {
        full += `<b>📋 EVIDENCE / DATA</b>\n<blockquote>`;
        full += extractEvidenceText(f.evidenceData, 10);
        full += `</blockquote>\n\n`;
    }
    
    if (f.references && f.references.length > 0) {
        full += `<b>🔗 REFERENSI</b>\n`;
        f.references.forEach((ref, i) => {
            const plainRef = ref.replace(/<[^>]*>/g, '').trim();
            full += `${i + 1}. ${escapeHTML(truncate(plainRef, 200))}\n`;
        });
        full += `\n`;
    }
    
    if (f.tests && f.tests.length > 0) {
        full += `<b>🧪 TES YANG DILAKUKAN</b>\n<blockquote>`;
        f.tests.forEach(t => {
            full += `├ <code>${t.uid}</code>\n└ <i>${escapeHTML(t.description)}</i>\n`;
        });
        full += `</blockquote>\n\n`;
    }
    
    full += `<i>⚠️ Gunakan informasi ini secara bertanggung jawab.</i>`;
    
    if (full.length > 4000) {
        const buffer = Buffer.from(full.replace(/<[^>]*>/g, ''), 'utf-8');
        await ctx.replyWithDocument(
            { source: buffer, filename: `Finding_${index + 1}_${scanId}.txt` },
            { caption: `📄 Detail lengkap untuk temuan #${index + 1}` }
        );
    } else {
        await ctx.reply(full, {
            parse_mode: 'HTML',
            ...Markup.inlineKeyboard([[Markup.button.callback('🔙 Kembali ke Detail', `find_${index}_${scanId}`)]])
        });
    }
});

// ==========================================
// 12. BACK TO SUMMARY
// ==========================================
bot.action(/^back_summary_(\d+)$/, async (ctx) => {
    const data = db.getScan(ctx.match[1]);
    if (!data) return ctx.answerCbQuery('Data tidak ditemukan.');
    await ctx.editMessageText(buildSummaryText(data), {
        parse_mode: 'HTML', ...buildSummaryButtons(data)
    }).catch(() => {});
    ctx.answerCbQuery();
});

// ==========================================
// 13. FILE DOWNLOAD HANDLERS
// ==========================================
bot.action(/dl_pdf_(\d+)/, async (ctx) => {
    const data = db.getScan(ctx.match[1]);
    if (!data || !data.pdfReport || !data.pdfReport.buffer) {
        return ctx.answerCbQuery('❌ PDF tidak tersedia untuk modul ini.', { show_alert: true });
    }
    ctx.answerCbQuery('⏳ Memproses PDF...');
    let pdfBuffer = data.pdfReport.buffer;
    if (pdfBuffer && pdfBuffer.type === 'Buffer' && Array.isArray(pdfBuffer.data)) {
        pdfBuffer = Buffer.from(pdfBuffer.data);
    }
    const safeTool = data.tool.title.replace(/[^a-zA-Z0-9]/g, '_');
    try {
        await ctx.replyWithDocument(
            { source: pdfBuffer, filename: `Laporan_${safeTool}_${data.scanId}.pdf` },
            { caption: `📄 <b>Laporan PDF</b>\nModul: ${data.tool.title}\nTarget: ${data.target.resolved}`, parse_mode: 'HTML' }
        );
    } catch (err) { ctx.reply('❌ Gagal mengirim PDF.'); }
});

bot.action(/dl_json_(\d+)/, async (ctx) => {
    const data = db.getScan(ctx.match[1]);
    if (!data) return ctx.answerCbQuery('Data tidak ditemukan.');
    ctx.answerCbQuery('⏳ Memproses JSON...');
    const clean = { ...data };
    if (clean.pdfReport && clean.pdfReport.buffer) delete clean.pdfReport.buffer;
    const buffer = Buffer.from(JSON.stringify(clean, null, 2), 'utf-8');
    const safeTool = data.tool.title.replace(/[^a-zA-Z0-9]/g, '_');
    await ctx.replyWithDocument(
        { source: buffer, filename: `Data_${safeTool}_${data.scanId}.json` },
        { caption: `📦 <b>Raw JSON</b>\nModul: ${data.tool.title}\nTarget: ${data.target.resolved}`, parse_mode: 'HTML' }
    );
});

bot.action(/dl_txt_(\d+)/, async (ctx) => {
    const data = db.getScan(ctx.match[1]);
    if (!data || !data.rawOutput) return ctx.answerCbQuery('❌ Raw TXT tidak tersedia.');
    ctx.answerCbQuery('⏳ Memproses TXT...');
    const textOutput = Array.isArray(data.rawOutput) ? data.rawOutput.join('\n') : String(data.rawOutput);
    const buffer = Buffer.from(textOutput, 'utf-8');
    const safeTool = data.tool.title.replace(/[^a-zA-Z0-9]/g, '_');
    await ctx.replyWithDocument(
        { source: buffer, filename: `Raw_${safeTool}_${data.scanId}.txt` },
        { caption: `📝 <b>Raw Text</b>\nModul: ${data.tool.title}\nTarget: ${data.target.resolved}`, parse_mode: 'HTML' }
    );
});

bot.action('noop', (ctx) => ctx.answerCbQuery());

// ==========================================
// 14. LAUNCH
// ==========================================
bot.launch().then(() => {
    console.log('====================================');
    console.log('🤖 PENTEST SCANNER BOT ONLINE');
    console.log('====================================');
});
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));