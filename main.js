const { app, BrowserWindow, ipcMain, protocol, nativeImage, dialog } = require('electron');

const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');

let lancedb;
let db;
let cardsTable;

const VECTOR_COLUMNS = ['oracle_vector', 'flavor_vector', 'mechanic_vector', 'combo_vector'];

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
  for (const col of VECTOR_COLUMNS) delete out[col];
  return JSON.parse(JSON.stringify(out, (_, v) =>
    typeof v === 'bigint' ? Number(v) : v
  ));
}

async function initDB(overridePath) {
  lancedb = lancedb || await import('@lancedb/lancedb');
  const settings = loadSettings();
  const dbPath = overridePath
    || settings.dbPath
    || process.env.LANCEDB_PATH;

  if (!dbPath) {
    throw new Error('No database path configured. Please set the database path in Settings.');
  }

  const dbDir = path.dirname(dbPath);
  const tableName = path.basename(dbPath).replace('.lance', '');

  db = await lancedb.connect(dbDir);
  cardsTable = await db.openTable(tableName);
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
    const filePath = decodeURIComponent(request.url.slice('cardimg://'.length));
    try {
      const data = fs.readFileSync(filePath);
      return new Response(data, { headers: { 'Content-Type': 'image/jpeg' } });
    } catch {
      return new Response(null, { status: 404 });
    }
  });

  try {
    await initDB();
  } catch (err) {
    console.warn('No DB loaded on startup:', err.message);
    // App continues — user can set path via Settings
  }

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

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
  if (!cardsTable) return { error: 'No database configured. Please set the database path in Settings.' };
  try {
    let q = cardsTable.search(query).limit(50);

    const conditions = [];

    if (filters.colors && filters.colors.length > 0) {
      const colorChecks = filters.colors.map(c => `array_has(color_identity, '${c}')`);
      conditions.push('(' + colorChecks.join(' OR ') + ')');
    }

    if (filters.type) {
      conditions.push(`type_line LIKE '%${filters.type.replace(/'/g, "''")}%'`);
    }

    if (filters.rarity) {
      conditions.push(`rarity = '${filters.rarity.replace(/'/g, "''")}'`);
    }

    if (conditions.length > 0) {
      q = q.where(conditions.join(' AND '));
    }

    const results = await q.toArray();
    return results.map(serializeRow);
  } catch (err) {
    return { error: err.message };
  }
});

// ── search:similar ─────────────────────────────────────────────────────────────

ipcMain.handle('search:similar', async (_event, { id, embeddingType, limit = 10 }) => {
  if (!cardsTable) return { error: 'No database configured. Please set the database path in Settings.' };
  try {
    const colMap = {
      oracle: 'oracle_vector',
      flavor: 'flavor_vector',
      mechanic: 'mechanic_vector',
      combo: 'combo_vector',
    };

    const vectorCol = colMap[embeddingType];
    if (!vectorCol) return { error: `Unknown embedding type: ${embeddingType}` };

    const rows = await cardsTable
      .query()
      .where(`id = '${id.replace(/'/g, "''")}'`)
      .select([vectorCol, 'face_name', 'flavor_text'])
      .limit(1)
      .toArray();

    if (!rows.length) return { error: `Card not found: ${id}` };

    const queryVector = rows[0][vectorCol];
    if (!queryVector) return { error: `No ${embeddingType} vector for this card` };

    const safeName = rows[0].face_name.replace(/'/g, "''");
    const safeFlavorText = (rows[0].flavor_text || '').replace(/'/g, "''");

    const excludeFilter = embeddingType === 'flavor'
      ? `NOT (face_name = '${safeName}' AND flavor_text = '${safeFlavorText}')`
      : `face_name != '${safeName}'`;

    const results = await cardsTable
      .search(Array.from(queryVector))
      .column(vectorCol)
      .where(excludeFilter)
      .limit(limit * 10)
      .toArray();

    const seen = new Set();
    return results
      .filter(r => {
        const key = embeddingType === 'flavor'
          ? `${r.face_name}\0${r.flavor_text || ''}`
          : r.face_name;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, limit)
      .map(r => ({ ...serializeRow(r), _distance: r._distance }));
  } catch (err) {
    return { error: err.message };
  }
});

// ── search:combo ───────────────────────────────────────────────────────────────

ipcMain.handle('search:combo', async (_event, { oracleText, limit = 10 }) => {
  if (!cardsTable) return { error: 'No database configured. Please set the database path in Settings.' };
  const { encodeComboQuery } = require('./src/embeddings');
  try {
    const vector = await encodeComboQuery(oracleText);
    const results = await cardsTable
      .search(Array.from(vector))
      .column('combo_vector')
      .limit(limit)
      .toArray();
    return results.map(r => ({ ...serializeRow(r), _distance: r._distance }));
  } catch (err) {
    return { error: err.message };
  }
});

// ── card:get ───────────────────────────────────────────────────────────────────

ipcMain.handle('card:get', async (_event, id) => {
  if (!cardsTable) return { error: 'No database configured. Please set the database path in Settings.' };
  try {
    const rows = await cardsTable
      .query()
      .where(`id = '${id.replace(/'/g, "''")}'`)
      .limit(1)
      .toArray();
    if (!rows.length) return null;
    return serializeRow(rows[0]);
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
