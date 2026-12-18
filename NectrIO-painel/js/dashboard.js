const sensors = [
  {key: 'dissolved_oxygen', name: 'Oxigênio dissolvido', unit: 'mg/L', decimals: 1},
  {key: 'water_temp', name: 'Temperatura da água', unit: '°C', decimals: 1},
  {key: 'ph', name: 'pH', unit: '', decimals: 2},
  {key: 'turbidity', name: 'Turbidez', unit: 'NTU', decimals: 1},
  {key: 'tds', name: 'TDS', unit: 'ppm', decimals: 0},
  {key: 'flow', name: 'Fluxo', unit: 'L/min', decimals: 2},
  {key: 'air_temp', name: 'Temperatura do ar', unit: '°C', decimals: 1},
  {key: 'humidity', name: 'Umidade', unit: '%', decimals: 0}
];
const byId = id => document.getElementById(id);
const timeZone = 'America/Sao_Paulo';
const day = 86400000;
const dateFormat = new Intl.DateTimeFormat('pt-BR', {dateStyle: 'short', timeStyle: 'short', timeZone});
const cards = new Map();
const range = byId('historyPeriod');
const comparisons = [];
let nextComparisonId = 0;
let recent = [];
let timeline = [];
let timeLoaded = false;
let requestVersion = 0;
let historyError = '';
let telemetryTimer;
let telemetryBusy = false;

for (const [index, sensor] of sensors.entries()) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'metric';
  button.setAttribute('aria-pressed', 'false');
  button.style.setProperty('--sensor-color', `var(--sensor-${index + 1})`);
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
  button.addEventListener('click', () => toggleSensor(sensor));
  cards.set(sensor.key, {button, value, status});
  byId('sensors').append(button);
}

function toggleSensor(sensor) {
  const existing = comparisons.find(panel => panel.sensors.includes(sensor));
  if (existing) {
    existing.sensors = existing.sensors.filter(item => item !== sensor);
    if (!existing.sensors.length) {
      existing.chart?.destroy();
      existing.element.remove();
      comparisons.splice(comparisons.indexOf(existing), 1);
    }
  } else {
    let panel = comparisons.find(item => item.sensors.length < 2);
    if (!panel) {
      panel = createComparison();
      comparisons.push(panel);
    }
    panel.sensors.push(sensor);
  }
  cards.get(sensor.key).button.setAttribute('aria-pressed', String(!existing));
  renderHistory();
}

function createComparison() {
  const id = ++nextComparisonId;
  const element = document.createElement('section');
  element.className = 'comparison-panel';
  element.setAttribute('aria-labelledby', `comparison-title-${id}`);
  const title = document.createElement('h3');
  title.id = `comparison-title-${id}`;
  const status = document.createElement('p');
  status.className = 'history-status';
  status.setAttribute('role', 'status');
  const area = document.createElement('div');
  area.className = 'chart-area';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  area.append(canvas);
  element.append(title, status, area);
  byId('historyPanels').append(element);
  return {element, title, status, area, canvas, sensors: [], chart: null};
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
  renderHistory();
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
    const stale = Date.now() - latest.time > measurement.staleAfter();
    pill(byId('telemetryStatus'), stale ? 'Telemetria desatualizada' : 'Leitura recente', stale ? 'warn' : 'good');
  }
  for (const sensor of sensors) {
    const card = cards.get(sensor.key);
    const reading = latest?.[sensor.key];
    const present = Number.isFinite(reading);
    const level = present ? measurement.level(sensor.key, reading) : '';
    card.value.nodeValue = present ? reading.toLocaleString('pt-BR', {minimumFractionDigits: sensor.decimals, maximumFractionDigits: sensor.decimals}) : '—';
    const label = present ? ({danger: 'Crítico', warn: 'Atenção', good: 'Faixa esperada'}[level] || 'Medição registrada') : 'Sem leitura';
    pill(card.status, label, level);
  }
}

function renderHistory() {
  byId('historyEmpty').hidden = comparisons.length > 0;
  if (!comparisons.length) return;
  const style = getComputedStyle(document.documentElement);
  const color = token => style.getPropertyValue(token).trim();
  const readings = [...timeline].sort((a, b) => a.time - b.time);
  const firstTime = readings[0]?.time;
  const lastTime = readings[readings.length - 1]?.time;
  const bounds = firstTime < lastTime ? {min: firstTime, max: lastTime} : {};

  for (const [index, panel] of comparisons.entries()) {
    panel.title.textContent = `Comparação ${index + 1}`;
    const missing = panel.sensors.filter(sensor => !readings.some(item => Number.isFinite(item[sensor.key])));
    panel.status.textContent = historyError || (!timeLoaded ? 'Carregando histórico…'
      : missing.length === panel.sensors.length ? 'Sem leituras dos sensores selecionados no período.'
      : missing.length ? 'Sem leituras no período: ' + missing.map(sensor => sensor.name).join(', ') + '.' : '');
    panel.area.hidden = !timeLoaded || !!historyError || missing.length === panel.sensors.length;
    if (panel.area.hidden) continue;
    if (typeof Chart !== 'function') {
      panel.status.textContent = 'O gráfico está indisponível. Os dados podem ser baixados em CSV.';
      panel.area.hidden = true;
      continue;
    }
    const datasets = panel.sensors.map((sensor, position) => ({
      label: sensor.name + (sensor.unit ? ` (${sensor.unit})` : ''),
      data: readings.map(item => ({x: item.time, y: Number.isFinite(item[sensor.key]) ? item[sensor.key] : null})),
      yAxisID: position === 0 ? 'left' : 'right',
      borderColor: color(`--sensor-${sensors.indexOf(sensor) + 1}`),
      backgroundColor: color(`--sensor-${sensors.indexOf(sensor) + 1}`),
      borderWidth: 2, fill: false, tension: .15, spanGaps: false,
      pointRadius: readings.length < 3 ? 4 : 0,
      pointHoverRadius: 4
    }));
    const scales = {
      x: {
        type: 'linear', ...bounds,
        grid: {color: color('--edge')},
        ticks: {color: color('--muted'), maxRotation: 0, maxTicksLimit: panel.area.clientWidth < 600 ? 3 : 5,
          callback: value => dateFormat.format(value)}
      }
    };
    for (const [position, sensor] of panel.sensors.entries()) {
      const axis = position === 0 ? 'left' : 'right';
      scales[axis] = {
        type: 'linear', position: axis,
        title: {display: true, text: datasets[position].label, color: datasets[position].borderColor},
        grid: {color: color('--edge'), drawOnChartArea: position === 0},
        ticks: {color: datasets[position].borderColor, maxTicksLimit: 6}
      };
    }
    panel.canvas.setAttribute('aria-label', 'Histórico: ' + datasets.map(dataset =>
      `${dataset.label}, eixo ${dataset.yAxisID === 'left' ? 'esquerdo' : 'direito'}`).join('; '));
    if (!panel.chart) panel.chart = new Chart(panel.canvas, {
      type: 'line', data: {datasets: []},
      options: {
        responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
        interaction: {mode: 'index', intersect: false},
        plugins: {
          legend: {display: true, onClick: () => {}, labels: {usePointStyle: true, pointStyle: 'line'}},
          tooltip: {callbacks: {
            title: items => dateFormat.format(items[0].parsed.x),
            label: item => {
              const sensor = panel.sensors[item.datasetIndex];
              const value = item.parsed.y.toLocaleString('pt-BR', {
                minimumFractionDigits: sensor.decimals, maximumFractionDigits: sensor.decimals
              });
              return `${sensor.name}: ${value}${sensor.unit ? ' ' + sensor.unit : ''}`;
            }
          }}
        }
      }
    });
    panel.chart.data.datasets = datasets;
    panel.chart.options.scales = scales;
    panel.chart.options.plugins.legend.labels.color = color('--ink');
    panel.chart.resize();
    panel.chart.update('none');
  }
}

// Preserve the initial oxygen view; every other card toggles independently.
toggleSensor(sensors[0]);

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
  if (!accessToken || telemetryBusy) return;
  clearTimeout(telemetryTimer);
  telemetryBusy = true;
  try {
    await measurement.refreshIfDue();
    recent = normalizePage(await apiFetch('/history?limit=60'));
    renderSummary();
    pill(byId('apiStatus'), 'API conectada', 'good');
    if (range.value === 'recent') await updatePeriod();
  } catch {
    pill(byId('apiStatus'), 'API indisponível', 'danger');
    renderSummary();
  } finally {
    telemetryBusy = false;
    clearTimeout(telemetryTimer);
    if (accessToken) telemetryTimer = setTimeout(updateTelemetry, measurement.values.poll_interval_ms);
  }
}

window.addEventListener('measurement-settings-changed', () => {
  renderSummary();
  clearTimeout(telemetryTimer);
  if (accessToken) telemetryTimer = setTimeout(updateTelemetry, measurement.values.poll_interval_ms);
});

openSession();
