let selectedCardId = null;


const searchInput   = document.getElementById('search-input');
const searchBtn     = document.getElementById('search-btn');
const resultsList   = document.getElementById('results-list');

// Query card (middle pane)
const cardImage        = document.getElementById('card-image');
const cardPlaceholder  = document.getElementById('card-image-placeholder');
const printingSelect   = document.getElementById('printing-select');
const cardName        = document.getElementById('card-name');
const cardMana        = document.getElementById('card-mana');
const cardType        = document.getElementById('card-type');
const cardOracle      = document.getElementById('card-oracle');
const cardFlavor      = document.getElementById('card-flavor');
const cardStats       = document.getElementById('card-stats');

// Result card (right pane)
const resultImage       = document.getElementById('result-image');
const resultPlaceholder = document.getElementById('result-image-placeholder');
const resultName        = document.getElementById('result-name');
const resultMana        = document.getElementById('result-mana');
const resultType        = document.getElementById('result-type');
const resultOracle      = document.getElementById('result-oracle');
const resultFlavor      = document.getElementById('result-flavor');
const resultStats       = document.getElementById('result-stats');

const embedType      = document.getElementById('embed-type');
const resultCount    = document.getElementById('result-count');
const similarBtn     = document.getElementById('similar-btn');
const simResults     = document.getElementById('similarity-results');


async function doSearch() {
  const query = searchInput.value.trim();
  if (!query) return;
  resultsList.textContent = 'Searching…';
  const res = await window.api.searchText({ query, filters: {} });
  if (res && res.error) {
    resultsList.textContent = `Error: ${res.error}`;
    return;
  }
  const seen = new Set();
  const cards = (res || []).filter(c => seen.has(c.face_name) ? false : seen.add(c.face_name));
  renderResultsList(cards);
}

function renderResultsList(cards) {
  resultsList.innerHTML = '';
  if (!cards.length) {
    resultsList.textContent = 'No results.';
    return;
  }
  for (const card of cards) {
    const item = document.createElement('div');
    item.className = 'result-item';
    item.dataset.id = card.id;
    item.innerHTML =
      `<div class="r-name">${esc(card.face_name)}</div>` +
      `<div class="r-bottom"><span class="r-type">${esc(card.type_line)}</span><span class="r-mana">${renderMana(card.mana_cost)}</span></div>`;
    item.addEventListener('click', () => selectCard(card.id));
    resultsList.appendChild(item);
  }
}

async function selectCard(id) {
  selectedCardId = id;
  similarBtn.disabled = false;

  document.querySelectorAll('.result-item').forEach(el => {
    el.classList.toggle('selected', el.dataset.id === id);
  });

  const card = await window.api.getCard(id);
  if (!card || card.error) return;

  cardName.textContent = card.face_name || '';
  document.getElementById('card-scryfall').innerHTML = card.face_name
    ? `<a class="scryfall-link" href="#" data-name="${esc(card.face_name)}">[Open in Scryfall]</a>` : '';
  cardMana.innerHTML    = renderMana(card.mana_cost);
  cardType.textContent  = card.type_line || '';
  cardOracle.innerHTML  = renderMana(esc(card.oracle_text || ''));
  cardFlavor.innerHTML  = renderMana(esc(card.flavor_text || ''));
  cardFlavor.style.display = card.flavor_text ? '' : 'none';

  const parts = [];
  if (card.power != null)   parts.push(`P/T: ${card.power}/${card.toughness}`);
  if (card.loyalty != null) parts.push(`Loyalty: ${card.loyalty}`);
  cardStats.textContent = parts.join('  ');

  await loadImage(card, cardImage, cardPlaceholder);

  // Populate printing selector
  const printings = await window.api.getPrintings(card.face_name);
  printingSelect.innerHTML = '';
  if (!printings || printings.error || printings.length <= 1) {
    printingSelect.classList.add('hidden');
  } else {
    printingSelect.classList.remove('hidden');
    for (const p of printings) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.set_code.toUpperCase()} — ${p.rarity}`;
      opt.dataset.imageUri = p.image_uri || '';
      if (p.id === card.id) opt.selected = true;
      printingSelect.appendChild(opt);
    }
  }

  clearResultPane();
  simResults.innerHTML = '';
}

async function loadImage(card, imgEl, placeholderEl) {
  imgEl.src = '';
  imgEl.style.display = 'none';
  placeholderEl.style.display = '';

  if (card && card.image_uri) {
    const localPath = await window.api.getImage(card.id, card.image_uri);
    if (localPath) {
      imgEl.src = `cardimg://${localPath.replace(/\\/g, '/')}`;
      imgEl.style.display = 'block';
      placeholderEl.style.display = 'none';
    }
  }
}

function clearResultPane() {
  resultImage.src = '';
  resultImage.style.display = 'none';
  resultPlaceholder.style.display = '';
  resultName.textContent = '';
  resultMana.innerHTML = '';
  resultType.textContent = '';
  resultOracle.innerHTML = '';
  resultFlavor.innerHTML = '';
  resultStats.textContent = '';
}

async function showResult(card) {
  resultName.textContent = card.face_name || '';
  document.getElementById('result-scryfall').innerHTML = card.face_name
    ? `<a class="scryfall-link" href="#" data-name="${esc(card.face_name)}">[Open in Scryfall]</a>` : '';
  resultMana.innerHTML    = renderMana(card.mana_cost);
  resultType.textContent  = card.type_line || '';
  resultOracle.innerHTML  = renderMana(esc(card.oracle_text || ''));
  resultFlavor.innerHTML  = renderMana(esc(card.flavor_text || ''));
  resultFlavor.style.display = card.flavor_text ? '' : 'none';

  const parts = [];
  if (card.power != null)   parts.push(`P/T: ${card.power}/${card.toughness}`);
  if (card.loyalty != null) parts.push(`Loyalty: ${card.loyalty}`);
  resultStats.textContent = parts.join('  ');

  await loadImage(card, resultImage, resultPlaceholder);
}

embedType.addEventListener('change', () => {
  similarBtn.disabled = selectedCardId === null;
});

similarBtn.addEventListener('click', async () => {
  if (!selectedCardId) return;
  const type = embedType.value;
  const limit = parseInt(resultCount.value, 10) || 10;

  simResults.textContent = 'Searching…';

  const res = await window.api.searchSimilar({ id: selectedCardId, embeddingType: type, limit });

  if (res && res.error) {
    simResults.textContent = `Error: ${res.error}`;
    return;
  }

  renderSimResults(res || [], type);
});

function simTextField(card, type) {
  if (type === 'flavor') return card.flavor_text || card.oracle_text || '';
  if (type === 'ability') return card.oracle_text || '';
  if (type === 'name') return card.face_name || '';
  if (type === 'profile') return card.type_line || '';
  return card.oracle_text || '';
}


function renderSimResults(cards, type) {
  simResults.innerHTML = '';
  if (!cards.length) {
    simResults.textContent = 'No results.';
    return;
  }
  const display = cards;
  for (const card of display) {
    const item = document.createElement('div');
    item.className = 'sim-item';
    item.innerHTML =
      `<div class="s-header">` +
        `<span class="s-name">${esc(card.face_name)}</span>` +
        `<span class="s-mana">${renderMana(card.mana_cost)}</span>` +
      `</div>` +
      `<div class="s-text">${esc(simTextField(card, type))}</div>`;
    item.addEventListener('click', () => {
      document.querySelectorAll('.sim-item').forEach(el => el.classList.remove('active'));
      item.classList.add('active');
      showResult(card);
    });
    simResults.appendChild(item);
  }
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderMana(cost) {
  if (!cost) return '';
  return cost.replace(/\{([^}]+)\}/g, (_, sym) => {
    const file = sym.replace(/\//g, '');
    return `<img class="mana-sym" src="symbols/${file}.svg" alt="{${sym}}" title="{${sym}}" />`;
  });
}


printingSelect.addEventListener('change', async () => {
  const opt = printingSelect.options[printingSelect.selectedIndex];
  const id = opt.value;
  const uri = opt.dataset.imageUri;
  if (uri) {
    const localPath = await window.api.getImage(id, uri);
    if (localPath) {
      cardImage.src = `cardimg://${localPath.replace(/\\/g, '/')}`;
      cardImage.style.display = 'block';
      cardPlaceholder.style.display = 'none';
    }
  }
});

document.addEventListener('click', e => {
  const link = e.target.closest('.scryfall-link');
  if (!link) return;
  e.preventDefault();
  const name = link.dataset.name;
  window.api.openExternal(`https://scryfall.com/search?q=!"${encodeURIComponent(name)}"`);
});

searchBtn.addEventListener('click', doSearch);
searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });

// ── Settings panel ─────────────────────────────────────────────────────────────
const settingsBtn        = document.getElementById('settings-btn');
const settingsPanel      = document.getElementById('settings-panel');
const settingsPathInput  = document.getElementById('settings-path-input');
const settingsBrowseBtn  = document.getElementById('settings-browse-btn');
const settingsConnectBtn = document.getElementById('settings-connect-btn');
const settingsCancelBtn  = document.getElementById('settings-cancel-btn');
const settingsStatus     = document.getElementById('settings-status');
const settingsLogInput   = document.getElementById('settings-log-input');
const settingsLogBrowse  = document.getElementById('settings-log-browse-btn');

settingsBtn.addEventListener('click', async () => {
  const s = await window.api.getSettings();
  settingsPathInput.value = s.dbPath || '';
  settingsLogInput.value = s._logPath || '';
  settingsStatus.textContent = '';
  settingsStatus.className = '';
  settingsPanel.classList.remove('hidden');
});

settingsCancelBtn.addEventListener('click', () => {
  settingsPanel.classList.add('hidden');
});

settingsBrowseBtn.addEventListener('click', async () => {
  const chosen = await window.api.openDirectory();
  if (chosen) settingsPathInput.value = chosen;
});

settingsLogBrowse.addEventListener('click', async () => {
  const chosen = await window.api.openFile({ title: 'Choose log file location', defaultName: 'debug.log' });
  if (chosen) settingsLogInput.value = chosen;
});

settingsConnectBtn.addEventListener('click', async () => {
  settingsStatus.textContent = 'Connecting…';
  settingsStatus.className = '';
  const result = await window.api.setSettings({
    dbPath: settingsPathInput.value.trim(),
    logPath: settingsLogInput.value.trim() || undefined,
  });
  if (result.ok) {
    settingsStatus.textContent = 'Connected.';
    settingsStatus.className = 'ok';
  } else {
    settingsStatus.textContent = `Error: ${result.error}`;
    settingsStatus.className = 'error';
  }
});
