const sensors = [
  {key: 'dissolved_oxygen', name: 'Oxigênio dissolvido', unit: 'mg/L', decimals: 1, alert: v => v < 3 ? 'danger' : v < 5 ? 'warn' : 'good'},
  {key: 'water_temp', name: 'Temperatura da água', unit: '°C', decimals: 1},
  {key: 'ph', name: 'pH', unit: '', decimals: 2, alert: v => v < 5.5 || v > 9.5 ? 'danger' : v < 6.5 || v > 8.5 ? 'warn' : 'good'},
  {key: 'turbidity', name: 'Turbidez', unit: 'NTU', decimals: 1, alert: v => v >= 30 ? 'danger' : v >= 15 ? 'warn' : 'good'},
  {key: 'tds', name: 'TDS', unit: 'ppm', decimals: 0, alert: v => v >= 500 ? 'warn' : 'good'},
  {key: 'flow', name: 'Fluxo', unit: 'L/min', decimals: 2},
  {key: 'air_temp', name: 'Temperatura do ar', unit: '°C', decimals: 1},
  {key: 'humidity', name: 'Umidade', unit: '%', decimals: 0}
];
const byId = id => document.getElementById(id);
const timeZone = 'America/Sao_Paulo';
const day = 86400000;
const staleAfter = 3600000;
const dateFormat = new Intl.DateTimeFormat('pt-BR', {dateStyle: 'short', timeStyle: 'short', timeZone});
const cards = new Map();
const range = byId('historyPeriod');
let chosen = sensors[0];
let chart;
let recent = [];
let timeline = [];
let timeLoaded = false;
let requestVersion = 0;
let historyError = '';

for (const sensor of sensors) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'metric';
  button.setAttribute('aria-pressed', String(sensor === chosen));
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = sensor.name;
  const amount = document.createElement('strong');
  const value = document.createTextNode('—');
  const unit = document.createElement('small');
  unit.textContent = ' ' + sensor.unit;
  amount.append(value, unit);
  const status = document.createElement('span');
  status.className = 'pill';
  status.textContent = 'Sem leitura';
  button.append(name, amount, status);
  button.addEventListener('click', () => {
    chosen = sensor;
    for (const [key, card] of cards) card.button.setAttribute('aria-pressed', String(key === sensor.key));
    renderHistory();
  });
  cards.set(sensor.key, {button, value, status});
  byId('sensors').append(button);
}

const themeButton = byId('themeBtn');
function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  themeButton.textContent = dark ? 'Tema claro' : 'Tema escuro';
  themeButton.setAttribute('aria-pressed', String(dark));
}
try { setTheme(localStorage.getItem('sw-theme') === 'dark'); } catch { setTheme(false); }
themeButton.addEventListener('click', () => {
  const dark = document.documentElement.dataset.theme !== 'dark';
  setTheme(dark);
  try { localStorage.setItem('sw-theme', dark ? 'dark' : 'light'); } catch {}
  if (chart) renderHistory();
});

function pill(element, label, color = '') {
  if (element.textContent !== label) element.textContent = label;
  element.className = color ? 'pill ' + color : 'pill';
}

function normalizePage(page) {
  return page.items.map(item => ({...item, time: new Date(item.timestamp).getTime()}))
    .filter(item => Number.isFinite(item.time));
}

function renderSummary() {
  const latest = recent[0];
  const stamp = byId('lastUpdate');
  if (!latest) {
    stamp.textContent = '—';
    pill(byId('telemetryStatus'), 'Aguardando leituras');
  } else {
    stamp.textContent = dateFormat.format(latest.time);
    const stale = Date.now() - latest.time > staleAfter;
    pill(byId('telemetryStatus'), stale ? 'Telemetria desatualizada' : 'Leitura recente', stale ? 'warn' : 'good');
  }
  for (const sensor of sensors) {
    const card = cards.get(sensor.key);
    const reading = latest?.[sensor.key];
    const present = Number.isFinite(reading);
    const level = present ? sensor.alert?.(reading) || '' : '';
    card.value.nodeValue = present ? reading.toLocaleString('pt-BR', {minimumFractionDigits: sensor.decimals, maximumFractionDigits: sensor.decimals}) : '—';
    const label = present ? ({danger: 'Crítico', warn: 'Atenção', good: 'Faixa esperada'}[level] || 'Medição registrada') : 'Sem leitura';
    pill(card.status, label, level);
  }
}

function renderHistory() {
  const label = [chosen.name, chosen.unit].filter(Boolean).join(' · ');
  byId('chartLabel').textContent = label;
  const points = timeline.filter(item => Number.isFinite(item[chosen.key]))
    .map(item => ({x: item.time, y: item[chosen.key]})).reverse();
  const status = byId('historyStatus');
  status.textContent = historyError || (!timeLoaded ? 'Carregando histórico…' : !points.length ? 'Sem leituras desse sensor no período.' : '');
  const area = byId('chartArea');
  area.hidden = !points.length || !timeLoaded || !!historyError;
  if (area.hidden) return;
  if (typeof Chart !== 'function') {
    status.textContent = 'O gráfico está indisponível. Os dados podem ser baixados em CSV.';
    area.hidden = true;
    return;
  }
  const style = getComputedStyle(document.documentElement);
  const color = token => style.getPropertyValue(token).trim();
  if (!chart) chart = new Chart(byId('historyChart'), {
    type: 'line',
    data: {datasets: [{data: [], borderWidth: 2, fill: true, tension: .15, spanGaps: false}]},
    options: {
      responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
      plugins: {legend: {display: false}, tooltip: {callbacks: {title: items => dateFormat.format(items[0].parsed.x)}}},
      scales: {x: {type: 'linear', ticks: {maxTicksLimit: 5, callback: value => dateFormat.format(value)}}, y: {ticks: {maxTicksLimit: 6}}}
    }
  });
  byId('historyChart').setAttribute('aria-label', 'Histórico de ' + label);
  const dataset = chart.data.datasets[0];
  Object.assign(dataset, {label, data: points, borderColor: color('--green'), backgroundColor: color('--green') + '18', pointRadius: points.length < 3 ? 4 : 0});
  for (const scale of Object.values(chart.options.scales)) {
    scale.grid.color = color('--edge');
    scale.ticks.color = color('--muted');
  }
  chart.resize();
  chart.update('none');
}

async function readHistory(cutoff = -Infinity, isCurrent = () => true) {
  const readings = [];
  let cursor;
  do {
    const params = new URLSearchParams({limit: '250'});
    if (cursor) params.set('cursor', cursor);
    const page = await apiFetch('/history?' + params);
    if (!isCurrent()) return [];
    const items = normalizePage(page);
    readings.push(...items.filter(item => item.time >= cutoff));
    cursor = items.some(item => item.time < cutoff) ? null : page.nextCursor;
  } while (cursor);
  return readings;
}

async function updatePeriod() {
  const version = ++requestVersion;
  const period = range.value;
  historyError = '';
  timeLoaded = false;
  timeline = [];
  renderHistory();
  try {
    const readings = period === 'recent' ? recent : await readHistory(Date.now() - Number(period) * day, () => version === requestVersion);
    if (version !== requestVersion) return;
    timeline = readings;
  } catch {
    if (version !== requestVersion) return;
    historyError = 'Não foi possível carregar o histórico.';
  }
  timeLoaded = true;
  renderHistory();
}

range.addEventListener('change', updatePeriod);

byId('csvBtn').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = 'Preparando CSV…';
  try {
    const readings = await readHistory();
    if (!readings.length) {
      button.textContent = 'Sem leituras';
      return;
    }
    const header = ['timestamp', 'dispositivo', ...sensors.map(sensor => sensor.key)];
    const rows = readings.reverse().map(item => [new Date(item.time).toISOString(), item.device || '', ...sensors.map(sensor => item[sensor.key] ?? '')].join(','));
    const blob = new Blob(['\uFEFF' + [header.join(','), ...rows].join('\r\n')], {type: 'text/csv;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'smartwater-historico.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    button.textContent = readings.length.toLocaleString('pt-BR') + ' leituras baixadas';
  } catch {
    button.textContent = 'Falha ao baixar CSV';
  } finally {
    setTimeout(() => {
      button.disabled = false;
      button.textContent = 'Baixar histórico em CSV';
    }, 3000);
  }
});

async function updateTelemetry() {
  if (!accessToken) return;
  try {
    recent = normalizePage(await apiFetch('/history?limit=60'));
    renderSummary();
    pill(byId('apiStatus'), 'API conectada', 'good');
    if (range.value === 'recent') await updatePeriod();
  } catch {
    pill(byId('apiStatus'), 'API indisponível', 'danger');
    renderSummary();
  }
  if (accessToken) setTimeout(updateTelemetry, 10000);
}

openSession();
