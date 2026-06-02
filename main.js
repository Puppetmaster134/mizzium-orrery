const { app, BrowserWindow, ipcMain, protocol, nativeImage, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const AdmZip = require('adm-zip');

let logPath = path.join(app.getPath('userData'), 'debug.log');
function log(...args) {
  const line = `${new Date().toISOString()} ${args.join(' ')}\n`;
  process.stdout.write(line);
  try { fs.appendFileSync(logPath, line); } catch { /* ignore */ }
}
function initLogPath() {
  const s = loadSettings();
  if (s.logPath) logPath = s.logPath;
}

let lancedb;
let db;
let tables = {};  // { cards, oracle, name, profile, flavor, abilities }

const VECTOR_COL = 'vector';

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(getSettingsPath(), 'utf8'));
  } catch {
    return {};
  }
}

function saveSettings(settings) {
  fs.writeFileSync(getSettingsPath(), JSON.stringify(settings, null, 2));
}

function serializeRow(row) {
  const out = { ...row };
  delete out[VECTOR_COL];
  return JSON.parse(JSON.stringify(out, (_, v) =>
    typeof v === 'bigint' ? Number(v) : v
  ));
}

function stddev(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

async function openTable(name) {
  try { return await db.openTable(name); } catch { return null; }
}

async function initDB(overridePath) {
  lancedb = lancedb || await import('@lancedb/lancedb');
  const settings = loadSettings();
  const dbPath = overridePath
    || settings.dbPath
    || process.env.LANCEDB_PATH;

  if (!dbPath) throw new Error('No database path configured. Please set the database path in Settings.');

  log('initDB: dbPath =', dbPath);
  const dbDir = path.dirname(dbPath);
  const base = path.basename(dbPath).replace('.lance', '');
  log('initDB: dbDir =', dbDir, '| base =', base);
  db = await lancedb.connect(dbDir);
  tables.cards     = await db.openTable(base);
  tables.oracle    = await openTable(base + '_oracle');
  tables.name      = await openTable(base + '_name');
  tables.profile   = await openTable(base + '_profile');
  tables.flavor    = await openTable(base + '_flavor');
  tables.abilities = await openTable(base + '_abilities');
  log('initDB: all tables loaded');
}

function createWindow() {
  const iconPath = path.join(__dirname, 'renderer', 'symbols', 'UR.png');
  const icon = nativeImage.createFromPath(iconPath);
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    icon,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'cardimg', privileges: { secure: true, supportFetchAPI: true } },
]);

app.whenReady().then(async () => {
  initLogPath();
  log('app ready | platform =', process.platform, '| userData =', app.getPath('userData'));

  protocol.handle('cardimg', (request) => {
    const raw = decodeURIComponent(request.url.slice('cardimg://'.length));
    const filePath = raw.replace(/^\/([A-Za-z]:)/, '$1');
    log('cardimg: raw =', raw, '| filePath =', filePath);
    try {
      const data = fs.readFileSync(filePath);
      return new Response(data, { headers: { 'Content-Type': 'image/jpeg' } });
    } catch (err) {
      log('cardimg: ERROR', err.message);
      return new Response(null, { status: 404 });
    }
  });

  await checkAndDownloadDB();
  try {
    await initDB();
  } catch (err) {
    log('initDB failed, retrying in 3s:', err.message);
    await new Promise(r => setTimeout(r, 3000));
    try {
      await initDB();
    } catch (err2) {
      log('initDB ERROR:', err2.message);
      console.warn('No DB loaded on startup:', err2.message);
    }
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ── helpers ────────────────────────────────────────────────────────────────────

async function fetchCardById(id) {
  const rows = await tables.cards
    .query()
    .where(`id = '${id.replace(/'/g, "''")}'`)
    .limit(1)
    .toArray();
  return rows[0] ? serializeRow(rows[0]) : null;
}

async function fetchCardByName(faceName) {
  const safe = faceName.replace(/'/g, "''");
  const rows = await tables.cards
    .query()
    .where(`face_name = '${safe}'`)
    .limit(1)
    .toArray();
  return rows[0] ? serializeRow(rows[0]) : null;
}

async function fetchVectorByName(tbl, faceName, extraFields = []) {
  const safe = faceName.replace(/'/g, "''");
  const rows = await tbl
    .query()
    .where(`face_name = '${safe}'`)
    .select([VECTOR_COL, 'face_name', ...extraFields])
    .limit(1)
    .toArray();
  return rows[0] || null;
}

async function annSearch(tbl, vector, excludeNames, limit) {
  const exclusions = excludeNames
    .map(n => `face_name != '${n.replace(/'/g, "''")}'`)
    .join(' AND ');
  let q = tbl.search(Array.from(vector)).column(VECTOR_COL).limit(limit);
  if (exclusions) q = q.where(exclusions);
  return q.toArray();
}

// ── settings ───────────────────────────────────────────────────────────────────
ipcMain.handle('settings:get', () => ({ ...loadSettings(), _logPath: logPath }));

ipcMain.handle('settings:set', async (_event, settings) => {
  try {
    await initDB(settings.dbPath);
    if (settings.logPath) logPath = settings.logPath;
    saveSettings(settings);
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('shell:openExternal', (_event, url) => shell.openExternal(url));

ipcMain.handle('dialog:openDirectory', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  return canceled ? null : filePaths[0];
});

ipcMain.handle('dialog:openFile', async (_event, { title, defaultName } = {}) => {
  const userData = app.getPath('userData');
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: title || 'Choose file',
    defaultPath: path.join(userData, defaultName || 'debug.log'),
    filters: [{ name: 'Log files', extensions: ['log', 'txt'] }, { name: 'All files', extensions: ['*'] }],
  });
  return canceled ? null : filePath;
});

// ── search:text ────────────────────────────────────────────────────────────────
ipcMain.handle('search:text', async (_event, { query, filters = {} }) => {
  if (!tables.cards) return { error: 'No database configured. Please set the database path in Settings.' };
  try {
    let q = tables.cards.search(query).limit(50);
    const conditions = [];
    if (filters.colors?.length > 0) {
      conditions.push('(' + filters.colors.map(c => `array_has(color_identity, '${c}')`).join(' OR ') + ')');
    }
    if (filters.type) {
      conditions.push(`type_line LIKE '%${filters.type.replace(/'/g, "''")}%'`);
    }
    if (filters.rarity) {
      conditions.push(`rarity = '${filters.rarity.replace(/'/g, "''")}'`);
    }
    if (conditions.length > 0) q = q.where(conditions.join(' AND '));
    const results = await q.toArray();
    return results.map(serializeRow);
  } catch (err) {
    return { error: err.message };
  }
});

// ── search:similar ─────────────────────────────────────────────────────────────
ipcMain.handle('search:similar', async (_event, { id, embeddingType, limit = 10 }) => {
  if (!tables.cards) return { error: 'No database configured. Please set the database path in Settings.' };
  try {
    if (embeddingType === 'ability') return searchByAbility(id, limit);

    const tblMap = { oracle: tables.oracle, name: tables.name, profile: tables.profile, flavor: tables.flavor };
    const tbl = tblMap[embeddingType];
    if (!tbl) return { error: `Unknown embedding type: ${embeddingType}` };

    const card = await fetchCardById(id);
    if (!card) return { error: `Card not found: ${id}` };

    const vectorRow = await fetchVectorByName(tbl, card.face_name,
      embeddingType === 'flavor' ? ['flavor_text'] : []);
    if (!vectorRow) return { error: `No ${embeddingType} vector for this card` };

    const excludeNames = embeddingType === 'flavor' ? [] : [card.face_name];
    let results = await annSearch(tbl, vectorRow[VECTOR_COL], excludeNames, limit * 10);

    if (embeddingType === 'flavor') {
      const origFlavor = vectorRow.flavor_text || '';
      results = results.filter(r =>
        !(r.face_name === card.face_name && (r.flavor_text || '') === origFlavor)
      );
    }

    const seen = new Set([card.face_name]);
    const deduped = [];
    for (const r of results) {
      const key = embeddingType === 'flavor'
        ? `${r.face_name}\0${r.flavor_text || ''}`
        : r.face_name;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(r);
      if (deduped.length >= limit) break;
    }

    const out = [];
    for (const r of deduped) {
      const cardData = await fetchCardByName(r.face_name);
      if (!cardData) continue;
      const extra = embeddingType === 'flavor' ? { _matched_flavor: r.flavor_text } : {};
      out.push({ ...cardData, _distance: r._distance, ...extra });
    }
    return out;
  } catch (err) {
    return { error: err.message };
  }
});

async function searchByAbility(id, limit) {
  if (!tables.abilities) return { error: 'Abilities table not found. Rebuild the database.' };

  const card = await fetchCardById(id);
  if (!card) return { error: `Card not found: ${id}` };

  const safeName = card.face_name.replace(/'/g, "''");
  const abilityRows = await tables.abilities
    .query()
    .where(`face_name = '${safeName}'`)
    .toArray();

  if (!abilityRows.length) return { error: 'No abilities found for this card.' };

  const scoreMap = new Map();

  for (const abilityRow of abilityRows) {
    const results = await tables.abilities
      .search(Array.from(abilityRow[VECTOR_COL]))
      .column(VECTOR_COL)
      .where(`face_name != '${safeName}'`)
      .limit(limit * 10)
      .toArray();

    if (!results.length) continue;
    const sd = stddev(results.map(r => r._distance));

    for (const r of results) {
      const score = (1 - r._distance) * sd;
      const existing = scoreMap.get(r.face_name);
      if (!existing || score > existing.score) {
        scoreMap.set(r.face_name, { score, matched_ability: r.ability_text });
      }
    }
  }

  const sorted = Array.from(scoreMap.entries())
    .sort((a, b) => b[1].score - a[1].score);

  const seenNames = new Set([card.face_name]);
  const out = [];
  for (const [faceName, { score, matched_ability }] of sorted) {
    if (out.length >= limit) break;
    if (seenNames.has(faceName)) continue;
    seenNames.add(faceName);
    const cardData = await fetchCardByName(faceName);
    if (!cardData) continue;
    out.push({ ...cardData, _score: score, _matched_ability: matched_ability });
  }
  return out;
}

// ── card:getPrintings ──────────────────────────────────────────────────────────
ipcMain.handle('card:getPrintings', async (_event, faceName) => {
  if (!tables.cards) return { error: 'No database configured. Please set the database path in Settings.' };
  try {
    const safe = faceName.replace(/'/g, "''");
    const rows = await tables.cards
      .query()
      .where(`face_name = '${safe}'`)
      .select(['id', 'face_name', 'set_code', 'rarity', 'image_uri'])
      .toArray();
    return rows.map(serializeRow).sort((a, b) => a.set_code.localeCompare(b.set_code));
  } catch (err) {
    return { error: err.message };
  }
});

// ── card:get ───────────────────────────────────────────────────────────────────
ipcMain.handle('card:get', async (_event, id) => {
  if (!tables.cards) return { error: 'No database configured. Please set the database path in Settings.' };
  try {
    return await fetchCardById(id);
  } catch (err) {
    return { error: err.message };
  }
});

// ── image:get ──────────────────────────────────────────────────────────────────
ipcMain.handle('image:get', async (_event, id, uri) => {
  if (!uri) return null;
  const cacheDir = path.join(app.getPath('userData'), 'image-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  const cachePath = path.join(cacheDir, `${id}.jpg`);
  if (fs.existsSync(cachePath)) return cachePath;
  log('image:get downloading', uri, '→', cachePath);
  try {
    await downloadFile(uri, cachePath);
    return cachePath;
  } catch (err) {
    log('image:get ERROR', id, err.message);
    return null;
  }
});

function downloadFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const proto = url.startsWith('https') ? https : http;
    const file = fs.createWriteStream(dest);
    proto.get(url, res => {
      if (res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307 || res.statusCode === 308) {
        file.close();
        fs.unlink(dest, () => {});
        return downloadFile(res.headers.location, dest, onProgress).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        file.close();
        fs.unlink(dest, () => {});
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const total = parseInt(res.headers['content-length'], 10) || 0;
      let downloaded = 0;
      res.on('data', chunk => {
        downloaded += chunk.length;
        onProgress?.(downloaded, total);
      });
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
    }).on('error', err => {
      file.close();
      fs.unlink(dest, () => {});
      reject(err);
    });
  });
}

function createProgressWindow() {
  const win = new BrowserWindow({
    width: 420,
    height: 180,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: 'Mizzium Orrery — First Launch',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });
  win.setMenuBarVisibility(false);
  const html = `<!DOCTYPE html><html><head><style>
    body{font-family:sans-serif;display:flex;flex-direction:column;
         align-items:center;justify-content:center;height:100vh;margin:0;background:#1a1a2e;color:#e0e0e0;}
    progress{width:80%;height:18px;accent-color:#7b61ff;}
    #status{margin-top:8px;font-size:13px;opacity:.8;}
    p{margin:0 0 12px;font-size:14px;}
  </style></head><body>
    <p>Downloading database, please wait…</p>
    <progress id="bar" value="0" max="100"></progress>
    <p id="status">Starting…</p>
    <script>
      const {ipcRenderer}=require('electron');
      ipcRenderer.on('progress',(_,{downloaded,total})=>{
        const dlMB=(downloaded/1048576).toFixed(1);
        const totMB=total?(total/1048576).toFixed(1):'?';
        document.getElementById('bar').value=total?(downloaded/total*100):0;
        document.getElementById('status').textContent=dlMB+' MB / '+totMB+' MB';
      });
    </script>
  </body></html>`;
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  return win;
}

async function checkAndDownloadDB() {
  const settings = loadSettings();
  if (settings.dbPath) { log('checkAndDownloadDB: dbPath already set, skipping'); return; }

  const { version } = require('./package.json');
  const DB_ZIP_URL = `https://github.com/Puppetmaster134/mizzium-orrery/releases/download/db-v${version}/cards.lance.zip`;
  const userData = app.getPath('userData');
  log('checkAndDownloadDB: url =', DB_ZIP_URL);

  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Choose where to save the Mizzium Orrery database',
    defaultPath: userData,
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: 'Save here',
  });
  if (canceled) { app.quit(); return; }
  const installDir = filePaths[0];

  const zipDest = path.join(userData, 'cards.lance.zip');

  const progressWin = createProgressWindow();

  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      await downloadFile(DB_ZIP_URL, zipDest, (downloaded, total) => {
        if (!progressWin.isDestroyed()) {
          progressWin.webContents.send('progress', { downloaded, total });
        }
      });

      log('download complete, extracting to', installDir);
      const zip = new AdmZip(zipDest);
      zip.extractAllTo(installDir, true);
      fs.unlinkSync(zipDest);

      const dbPath = path.join(installDir, 'cards.lance');
      log('extraction done, dbPath =', dbPath);
      saveSettings({ ...loadSettings(), dbPath });

      // Wait for the OS to finish flushing extracted files before LanceDB opens them
      await new Promise(r => setTimeout(r, 3000));

      progressWin.close();
      return;
    } catch (err) {
      log('checkAndDownloadDB ERROR:', err.message);
      try { fs.unlinkSync(zipDest); } catch { /* already gone */ }
      const { response } = await dialog.showMessageBox(progressWin, {
        type: 'error',
        title: 'Download Failed',
        message: `Failed to download the database:\n${err.message}`,
        buttons: ['Retry', 'Quit'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 1) { app.quit(); return; }
    }
  }
}
