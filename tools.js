const fs = require('fs');
const path = require('path');

const BASE_URL = 'https://pentest-tools.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// ✅ FIX: Hapus 'waf-detector' (dead code, sudah digabung ke website-recon)
const TOOLS = {
    'website-scanner': { id: 170, title: 'Website Scanner', mode: 'url', rawOnly: false, path: '/website-vulnerability-scanning/website-scanner', params: { scan_type: 'light' } },
    'website-recon': { id: 310, title: 'Website Recon & WAF', mode: 'url', rawOnly: false, path: '/information-gathering/website-reconnaissance-discover-web-application-technologies', params: null },
    'ssl-tls': { id: 350, title: 'SSL/TLS Scanner', mode: 'hostname', rawOnly: false, path: '/network-vulnerability-scanning/ssl-tls-scanner', params: { check_alive: false, preset: 'custom', port_type: 'port_list', port_list: [443], scanning_engines: ['ssl_tls'], protocol_type: 'tcp' } },
    'subdomain-finder': { id: 20, title: 'Subdomain Finder', mode: 'domain', rawOnly: false, path: '/information-gathering/find-subdomains-of-domain', params: { scan_type: 'light', web_details: true, whois_info: false } },
    'whois': { id: 30, title: 'Whois Lookup', mode: 'domain', rawOnly: true, path: '/utils/whois-lookup-online', params: null },
    'icmp-ping': { id: 240, title: 'ICMP Ping', mode: 'hostname', rawOnly: true, path: '/utils/icmp-ping-online', params: null },
    'wordpress-scanner': { id: 270, title: 'WordPress Scanner', mode: 'url', rawOnly: false, path: '/cms-vulnerability-scanning/wordpress-scanner-online-wpscan', params: { scan_type: 'light' } },
    'domain-finder': { id: 390, title: 'Domain Finder', mode: 'domain', rawOnly: false, path: '/information-gathering/find-domains-owned-by-company', params: null }
};

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function collectCookies(res, jar) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const raw of list) {
        const pair = raw.split(';')[0];
        const eq = pair.indexOf('=');
        if (eq > 0) jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
}

function formatCookieHeader(jar) { return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '); }

function normalizeTarget(rawTarget, mode) {
    const cleaned = String(rawTarget || '').trim();
    if (!cleaned) throw new Error('target is required');
    
    if (mode === 'url') {
        const withProto = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
        return withProto.replace(/\/+$/, '');
    }
    const noProto = cleaned.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    return mode === 'domain' ? noProto.replace(/:\d+$/, '') : noProto;
}

// ✅ FIX: Timeout helper untuk fetch (AbortController)
async function fetchWithTimeout(url, options = {}, timeoutMs = 60000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { ...options, signal: controller.signal });
        return res;
    } catch (err) {
        if (err.name === 'AbortError') {
            throw new Error(`Request timeout setelah ${timeoutMs}ms: ${url.slice(0, 80)}`);
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

async function createSession(toolPath = TOOLS['website-scanner'].path) {
    const cookies = {};
    const pageUrl = `${BASE_URL}${toolPath}`;
    // ✅ FIX: Pakai fetchWithTimeout
    const pageRes = await fetchWithTimeout(pageUrl, { 
        headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml' } 
    }, 30000);
    if (!pageRes.ok) throw new Error(`failed to initialize page (HTTP ${pageRes.status})`);
    collectCookies(pageRes, cookies);
    const html = await pageRes.text();
    const csrfMatch = html.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/i);
    if (!csrfMatch) throw new Error('csrf token not found on page');
    const csrf = csrfMatch[1];

    // ✅ FIX: Pakai fetchWithTimeout
    const tokRes = await fetchWithTimeout(`${BASE_URL}/api/auth/token`, {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Accept': 'application/json', 'csrf-token': csrf, 'Cookie': formatCookieHeader(cookies), 'Origin': BASE_URL, 'Referer': pageUrl }
    }, 30000);
    collectCookies(tokRes, cookies);
    if (!tokRes.ok) {
        const txt = await tokRes.text();
        throw new Error(`failed to obtain guest token (HTTP ${tokRes.status}): ${txt.slice(0, 160)}`);
    }
    return { csrf, cookies, referer: pageUrl };
}

async function apiRequest(endpoint, options = {}) {
    const session = options.session || await createSession();
    const { method = 'GET', body, headers = {}, responseType = 'json', timeoutMs = 60000 } = options;

    const reqHeaders = {
        'User-Agent': UA,
        'Accept': responseType === 'pdf' ? 'application/pdf' : (responseType === 'text' ? '*/*' : 'application/json'),
        'csrf-token': session.csrf,
        'Cookie': formatCookieHeader(session.cookies),
        'Origin': BASE_URL,
        'Referer': session.referer || `${BASE_URL}${TOOLS['website-scanner'].path}`,
        ...headers
    };
    if (body !== undefined && !reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';

    // ✅ FIX: Pakai fetchWithTimeout + configurable timeout
    const res = await fetchWithTimeout(`${BASE_URL}/api/auth${endpoint}`, {
        method, headers: reqHeaders,
        body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
    }, timeoutMs);
    collectCookies(res, session.cookies);

    if (responseType === 'pdf') {
        if (!res.ok) throw new Error(`PDF download failed (HTTP ${res.status})`);
        return Buffer.from(await res.arrayBuffer());
    }

    const text = await res.text();
    let data = text;
    if (responseType === 'json') {
        try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
    }

    if (!res.ok) {
        const msg = (data && typeof data === 'object' && (data.message || data.error)) || `HTTP ${res.status}`;
        const err = new Error(String(msg)); err.status = res.status; err.details = data;
        throw err;
    }
    return data;
}

function listTools() {
    return Object.entries(TOOLS).map(([key, cfg]) => ({ key, id: cfg.id, title: cfg.title, targetMode: cfg.mode, url: `${BASE_URL}${cfg.path}` }));
}

async function startScan(target, toolKey = 'website-scanner', options = {}) {
    const tool = TOOLS[toolKey];
    if (!tool) throw new Error(`unknown tool "${toolKey}". available: ${Object.keys(TOOLS).join(', ')}`);
    
    const targetName = normalizeTarget(target, tool.mode);
    const session = options.session || await createSession(tool.path);
    const payload = { redirect_level: options.redirectLevel || 'same_domain', target_name: targetName, tool_id: tool.id };
    if (tool.params) payload.tool_params = { ...tool.params, ...(options.toolParams || {}) };

    const created = await apiRequest('/scans', { method: 'POST', session, body: payload });
    const scanId = created && created.data && created.data.created_id;
    const targetId = created && created.data && created.data.target_id;
    if (!scanId) throw new Error('scan did not return created_id');

    let targetInfo = null;
    if (targetId) {
        try {
            const tRes = await apiRequest(`/targets/${targetId}`, { session });
            targetInfo = tRes && tRes.data ? tRes.data : null;
        } catch (_) { targetInfo = null; }
    }

    return {
        scanId, targetId,
        tool: { key: toolKey, id: tool.id, title: tool.title },
        target: { initial: targetName, resolved: targetInfo ? targetInfo.name : targetName, description: targetInfo ? targetInfo.description : null },
        session
    };
}

async function getStatus(scanId, session) { return (await apiRequest(`/scans_internal/${scanId}`, { session, timeoutMs: 30000 }))?.data || null; }
async function getOutput(scanId, session) { return (await apiRequest(`/scans_internal/${scanId}/output`, { session, timeoutMs: 60000 }))?.data || null; }
async function getRawOutput(scanId, session) { return (await apiRequest(`/scans/${scanId}/raw`, { session, responseType: 'json', timeoutMs: 30000 }))?.data || null; }
async function stopScan(scanId, session) { return apiRequest(`/scans/${scanId}/stop`, { method: 'POST', session, timeoutMs: 15000 }); }

async function downloadPdf(scanId, outPath = null, session = null) {
    if (!scanId) throw new Error('scanId is required');
    // ✅ FIX: Timeout lebih panjang untuk PDF (bisa besar)
    const buf = await apiRequest(`/scans_internal/${scanId}/output`, { session, responseType: 'pdf', timeoutMs: 120000 });
    if (outPath) {
        const resolved = path.resolve(outPath);
        fs.writeFileSync(resolved, buf);
        return { scanId: Number(scanId), savedTo: resolved, size: buf.length };
    }
    return { scanId: Number(scanId), size: buf.length, buffer: buf };
}

function summarizeFindings(output) {
    const list = Array.isArray(output) ? output : (output && Array.isArray(output.data) ? output.data : null);
    if (!list) return { findingsCount: null, output };

    const riskMap = { 0: 'info', 1: 'low', 2: 'medium', 3: 'high', 4: 'critical' };
    const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    
    const findings = list.map(item => {
        const sev = typeof item.risk_level === 'number' ? (riskMap[item.risk_level] || String(item.risk_level)) : (item.risk_level || 'info');
        const sevKey = String(sev).toLowerCase();
        if (counts[sevKey] !== undefined) counts[sevKey] += 1;

        const classification = item.classification || {};
        const vulnEvidence = item.vuln_evidence || {};
        
        let requestResponseUrl = null;
        if (vulnEvidence.type === 'table' && Array.isArray(vulnEvidence.data)) {
            const rrData = vulnEvidence.data.find(d => d.request_response_data);
            if (rrData) requestResponseUrl = rrData.request_response_data.value;
        }

        // Handle khusus untuk domain-finder
        if (item.domain || item.company) {
            return {
                id: item.id || Math.random(),
                name: item.domain || 'Unknown Domain',
                company: item.company || 'Unknown Company',
                email: item.email || null,
                sources: item.sources || null,
                certainty: item.certainty || null,
                riskLevel: 'info',
                port: null,
                cvss: null, cves: null, cwe: null, epss: null,
                requestResponseUrl: null,
                description: `Domain: ${item.domain}\nCompany: ${item.company}`,
                recommendation: null,
                evidenceData: null,
                references: [],
                tests: [],
                rawApiData: item
            };
        }

        return {
            id: item.id,
            name: item.name,
            riskLevel: sev,
            port: item.port ?? null,
            cvss: classification.cvssv3 || classification.cvss || null,
            cves: classification.cve && classification.cve.length > 0 ? classification.cve : null,
            cwe: classification.cwe || null,
            epss: classification.epss_score || null,
            requestResponseUrl: requestResponseUrl,
            description: item.vuln_description || item.description || null,
            riskExplanation: item.risk_description || null,
            recommendation: item.recommendation || null,
            evidenceData: vulnEvidence.data || null,
            references: item.references || [],
            tests: (item.tests || []).map(t => ({ uid: t.uid, description: t.description, performedAt: t.performed_at })),
            rawApiData: item
        };
    });

    // ✅ FIX: Validation — log warning kalau findings kosong tapi list tidak kosong (parser mungkin gagal)
    if (findings.length === 0 && list.length > 0) {
        console.warn(`[PARSER WARNING] ${list.length} item dari API tapi 0 findings ter-parse.`);
        console.warn(`[PARSER WARNING] Sample keys: ${Object.keys(list[0] || {}).join(', ')}`);
    }
    
    // ✅ FIX: Deteksi kalau seharusnya ada findings (dari item.name) tapi tidak ada yang punya risk_level
    const hasExpectedFindings = list.length > 0 && list.some(i => i.name || i.vuln_id);
    const allParsedAsInfo = findings.length > 0 && findings.every(f => f.riskLevel === 'info');
    if (hasExpectedFindings && allParsedAsInfo && findings.length > 3) {
        console.warn(`[PARSER WARNING] Semua ${findings.length} findings jadi "info" — mungkin struktur API berubah`);
    }

    return { findingsCount: findings.length, severityCounts: counts, findings };
}

async function scan(target, options = {}) {
    const toolKey = options.tool || 'website-scanner';
    const tool = TOOLS[toolKey];
    if (!tool) throw new Error(`unknown tool "${toolKey}"`);

    const pollIntervalMs = Number(options.pollIntervalMs) || 3000;
    const timeoutMs = Number(options.timeoutMs) || 300000;
    
    const started = await startScan(target, toolKey, options);
    const { scanId, session } = started;
    const deadline = Date.now() + timeoutMs;

    let statusInfo = null;
    let lastStatus = null;
    while (Date.now() < deadline) {
        statusInfo = await getStatus(scanId, session);
        const state = statusInfo && statusInfo.status_name;
        
        // ✅ FIX: Log perubahan status (untuk debugging)
        if (state !== lastStatus) {
            console.log(`[SCAN ${scanId}] Status: ${state} (${statusInfo?.progress || 0}%)`);
            lastStatus = state;
        }
        
        if (state === 'finished') break;
        if (['stopped', 'failed to start', 'connection error', 'timed out'].includes(state)) throw new Error(`scan ended with status: ${state}`);
        await sleep(pollIntervalMs);
    }

    if (!statusInfo || statusInfo.status_name !== 'finished') throw new Error(`scan timed out setelah ${timeoutMs}ms`);

    let structuredOutput = null;
    let rawOutput = null;
    if (!tool.rawOnly) structuredOutput = await getOutput(scanId, session);
    if (tool.rawOnly || options.includeRaw) {
        try { rawOutput = await getRawOutput(scanId, session); } catch (_) { rawOutput = null; }
    }

    let pdfReport = null;
    if (options.savePdf) {
        try {
            pdfReport = await downloadPdf(scanId, options.savePdf === true ? null : options.savePdf, session);
        } catch (pdfErr) {
            console.warn('[PDF] Download gagal (non-fatal):', pdfErr.message);
        }
    }

    const parsed = structuredOutput ? summarizeFindings(structuredOutput) : null;
    
    return {
        scanId, targetId: started.targetId, tool: started.tool, target: started.target,
        scanInfo: {
            status: statusInfo.status_name, progress: statusInfo.progress,
            startTime: statusInfo.start_time, endTime: statusInfo.end_time, duration: statusInfo.duration,
            resultSummary: statusInfo.result_summary || (parsed ? parsed.severityCounts : null)
        },
        ...(parsed || {}),
        ...(rawOutput !== null ? { rawOutput } : {}),
        ...(pdfReport ? { pdfReport } : {})
    };
}

function showUsage() {
    const file = path.basename(__filename);
    console.log([
        'Usage:',
        ` node ${file} scan <url>`,
        ` node ${file} pdf <url> <output.pdf>`,
        ` node ${file} tool <toolKey> <target>`,
        ` node ${file} tools`
    ].join('\n'));
}

async function main() {
    const args = process.argv.slice(2);
    const action = args[0];
    if (!action) return showUsage();

    const start = Date.now();
    try {
        let result;
        if (action === 'tools') result = listTools();
        else if (action === 'scan') { if (!args[1]) return showUsage(); result = await scan(args[1]); }
        else if (action === 'pdf') { if (!args[1] || !args[2]) return showUsage(); result = await scan(args[1], { savePdf: args[2] }); }
        else if (action === 'tool') { if (!args[1] || !args[2]) return showUsage(); result = await scan(args[2], { tool: args[1] }); }
        else return showUsage();

        console.log(JSON.stringify({ time: `${Date.now() - start}ms`, status: true, result }, null, 2));
    } catch (err) {
        console.log(JSON.stringify({ time: `${Date.now() - start}ms`, status: false, error: err.message }, null, 2));
    }
}

module.exports = { TOOLS, createSession, apiRequest, listTools, startScan, getStatus, getOutput, getRawOutput, stopScan, downloadPdf, scan };

if (require.main === module) main();
