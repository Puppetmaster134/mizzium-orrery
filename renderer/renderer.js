let selectedCardId = null;
let queryCard = null; // the card whose image is shown when no sim result is focused

const searchInput   = document.getElementById('search-input');
const searchBtn     = document.getElementById('search-btn');
const resultsList   = document.getElementById('results-list');

const cardImage       = document.getElementById('card-image');
const cardImageWrap   = document.getElementById('card-image-wrap');
const cardPlaceholder = document.getElementById('card-image-placeholder');
const cardName        = document.getElementById('card-name');
const cardMana        = document.getElementById('card-mana');
const cardType        = document.getElementById('card-type');
const cardOracle      = document.getElementById('card-oracle');
const cardFlavor      = document.getElementById('card-flavor');
const cardStats       = document.getElementById('card-stats');

const embedType      = document.getElementById('embed-type');
const resultCount    = document.getElementById('result-count');
const similarBtn     = document.getElementById('similar-btn');
const comboNote      = document.getElementById('combo-note');
const simResults     = document.getElementById('similarity-results');
const collapseDupes  = document.getElementById('collapse-dupes');


async function doSearch() {
  const query = searchInput.value.trim();
  if (!query) return;
  resultsList.textContent = 'Searching…';
  const res = await window.api.searchText({ query, filters: {} });
  if (res && res.error) {
    resultsList.textContent = `Error: ${res.error}`;
    return;
  }
  let cards = res || [];
  if (collapseDupes.checked) {
    const seen = new Set();
    cards = cards.filter(c => seen.has(c.face_name) ? false : seen.add(c.face_name));
  }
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
      `<span class="r-set">${esc(card.set_code.toUpperCase())}</span>` +
      `<span class="r-name">${esc(card.face_name)}</span>` +
      `<span class="r-type">${esc(card.type_line)}</span>` +
      `<span class="r-mana">${renderMana(card.mana_cost)}</span>`;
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

  cardName.textContent  = card.face_name || '';
  cardMana.innerHTML    = renderMana(card.mana_cost);
  cardType.textContent   = card.type_line || '';
  cardOracle.innerHTML = renderMana(esc(card.oracle_text || ''));
  cardFlavor.innerHTML = renderMana(esc(card.flavor_text || ''));
  cardFlavor.style.display = card.flavor_text ? '' : 'none';

  const parts = [];
  if (card.power != null)   parts.push(`P/T: ${card.power}/${card.toughness}`);
  if (card.loyalty != null) parts.push(`Loyalty: ${card.loyalty}`);
  cardStats.textContent = parts.join('  ');

  queryCard = card;
  await showImage(card);

  simResults.innerHTML = '';
}

async function showImage(card) {
  cardImage.src = '';
  cardImage.style.display = 'none';
  cardPlaceholder.style.display = '';

  if (card && card.image_uri) {
    const localPath = await window.api.getImage(card.id, card.image_uri);
    if (localPath) {
      cardImage.src = `cardimg://${localPath}`;
      cardImage.style.display = 'block';
      cardPlaceholder.style.display = 'none';
    }
  }
}

embedType.addEventListener('change', () => {
  const isCombo = embedType.value === 'combo';
  comboNote.classList.toggle('hidden', !isCombo);
  if (isCombo) {
    similarBtn.disabled = true;
  } else {
    similarBtn.disabled = selectedCardId === null;
  }
});

similarBtn.addEventListener('click', async () => {
  if (!selectedCardId) return;
  const type = embedType.value;
  const limit = parseInt(resultCount.value, 10) || 10;

  simResults.textContent = 'Searching…';

  let res;
  if (type === 'combo') {
    const card = await window.api.getCard(selectedCardId);
    res = await window.api.searchCombo({ oracleText: card.oracle_text, limit });
  } else {
    res = await window.api.searchSimilar({ id: selectedCardId, embeddingType: type, limit });
  }

  if (res && res.error) {
    simResults.textContent = `Error: ${res.error}`;
    if (type === 'combo') comboNote.classList.remove('hidden');
    return;
  }

  renderSimResults(res || [], type);
});

function simTextField(card, type) {
  if (type === 'flavor') return card.flavor_text || card.oracle_text || '';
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
      showImage(card);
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

document.getElementById('card-detail').addEventListener('click', () => {
  if (queryCard) {
    document.querySelectorAll('.sim-item').forEach(el => el.classList.remove('active'));
    showImage(queryCard);
  }
});

searchBtn.addEventListener('click', doSearch);
searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });

// ── Settings panel ─────────────────────────────────────────────────────────────
const settingsBtn       = document.getElementById('settings-btn');
const settingsPanel     = document.getElementById('settings-panel');
const settingsPathInput = document.getElementById('settings-path-input');
const settingsBrowseBtn = document.getElementById('settings-browse-btn');
const settingsConnectBtn= document.getElementById('settings-connect-btn');
const settingsCancelBtn = document.getElementById('settings-cancel-btn');
const settingsStatus    = document.getElementById('settings-status');

settingsBtn.addEventListener('click', async () => {
  const s = await window.api.getSettings();
  settingsPathInput.value = s.dbPath || '';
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

settingsConnectBtn.addEventListener('click', async () => {
  settingsStatus.textContent = 'Connecting…';
  settingsStatus.className = '';
  const result = await window.api.setSettings({ dbPath: settingsPathInput.value.trim() });
  if (result.ok) {
    settingsStatus.textContent = 'Connected.';
    settingsStatus.className = 'ok';
  } else {
    settingsStatus.textContent = `Error: ${result.error}`;
    settingsStatus.className = 'error';
  }
});
