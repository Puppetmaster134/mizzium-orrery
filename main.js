const { app, BrowserWindow, ipcMain, protocol, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');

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
    || process.env.LANCEDB_PATH
    || path.join(app.getAppPath(), 'data', 'cards.lance');
  const dbDir = path.dirname(dbPath);
  const base = path.basename(dbPath).replace('.lance', '');
  db = await lancedb.connect(dbDir);
  tables.cards     = await db.openTable(base);
  tables.oracle    = await openTable(base + '_oracle');
  tables.name      = await openTable(base + '_name');
  tables.profile   = await openTable(base + '_profile');
  tables.flavor    = await openTable(base + '_flavor');
  tables.abilities = await openTable(base + '_abilities');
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
  protocol.handle('cardimg', (request) => {
    // request.url is e.g. cardimg:///home/user/... or cardimg://C:/Users/...
    // Convert to a proper file URL and let Electron resolve it
    const raw = decodeURIComponent(request.url.slice('cardimg://'.length));
    // On Windows raw may be /C:/Users/... — normalize to C:/Users/...
    const filePath = raw.replace(/^\/([A-Za-z]:)/, '$1');
    try {
      const data = fs.readFileSync(filePath);
      return new Response(data, { headers: { 'Content-Type': 'image/jpeg' } });
    } catch {
      return new Response(null, { status: 404 });
    }
  });

  await initDB();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ── helpers ────────────────────────────────────────────────────────────────────

// Fetch one card row by id from the cards (metadata) table
async function fetchCardById(id) {
  const rows = await tables.cards
    .query()
    .where(`id = '${id.replace(/'/g, "''")}'`)
    .limit(1)
    .toArray();
  return rows[0] ? serializeRow(rows[0]) : null;
}

// Fetch best card row for a face_name (first by id sort — stable canonical)
async function fetchCardByName(faceName) {
  const safe = faceName.replace(/'/g, "''");
  const rows = await tables.cards
    .query()
    .where(`face_name = '${safe}'`)
    .limit(1)
    .toArray();
  return rows[0] ? serializeRow(rows[0]) : null;
}

// Fetch vector row from an embedding table by face_name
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

// ANN search on a vector table, exclude a set of face_names, return top N
async function annSearch(tbl, vector, excludeNames, limit) {
  const exclusions = excludeNames
    .map(n => `face_name != '${n.replace(/'/g, "''")}'`)
    .join(' AND ');
  let q = tbl.search(Array.from(vector)).column(VECTOR_COL).limit(limit);
  if (exclusions) q = q.where(exclusions);
  return q.toArray();
}

// ── settings ───────────────────────────────────────────────────────────────────
ipcMain.handle('settings:get', () => loadSettings());

ipcMain.handle('settings:set', async (_event, settings) => {
  try {
    await initDB(settings.dbPath);
    saveSettings(settings);
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('dialog:openDirectory', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  return canceled ? null : filePaths[0];
});

// ── search:text ────────────────────────────────────────────────────────────────
ipcMain.handle('search:text', async (_event, { query, filters = {} }) => {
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

    // For flavor: exclude exact (name, flavor_text) pair; for others: exclude by name
    const excludeNames = embeddingType === 'flavor' ? [] : [card.face_name];
    let results = await annSearch(tbl, vectorRow[VECTOR_COL], excludeNames, limit * 10);

    // For flavor: additionally filter out exact same flavor_text
    if (embeddingType === 'flavor') {
      const origFlavor = vectorRow.flavor_text || '';
      results = results.filter(r =>
        !(r.face_name === card.face_name && (r.flavor_text || '') === origFlavor)
      );
    }

    // Dedupe by face_name (flavor: by face_name+flavor_text)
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

    // Join back to cards table for metadata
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

  const scoreMap = new Map(); // face_name -> { score, matched_ability }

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
  try {
    await downloadFile(uri, cachePath);
    return cachePath;
  } catch {
    return null;
  }
});

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const proto = url.startsWith('https') ? https : http;
    const file = fs.createWriteStream(dest);
    proto.get(url, res => {
      if (res.statusCode !== 200) {
        file.close();
        fs.unlink(dest, () => {});
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
    }).on('error', err => {
      file.close();
      fs.unlink(dest, () => {});
      reject(err);
    });
  });
}
