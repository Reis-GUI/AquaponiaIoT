const CONFIG = {
  region: "sa-east-1",
  identityPoolId: "sa-east-1:7853488e-ceb9-432f-a89a-1debd2e61aaa",               
  iotEndpoint: "a3cm62i6pubgv9-ats.iot.sa-east-1.amazonaws.com", 
  topic: "smartwater/telemetry",
  // URL da API (API Gateway + Lambda) que lê o histórico salvo no DynamoDB.
  // Preencha depois de seguir o passo a passo do backend. Ex:
  // "https://abcd1234.execute-api.sa-east-1.amazonaws.com"
  apiUrl: "https://efvfw89h69.execute-api.sa-east-1.amazonaws.com",
  turbidityWarnAt: 15,                // NTU acima disso = atenção
  turbidityDangerAt: 30,              // NTU acima disso = crítico
  tdsWarnAt: 500,                     // ppm acima disso = atenção
  phLow: 6.5,                         // abaixo disso = atenção (ácido)
  phHigh: 8.5,                        // acima disso = atenção (alcalino)
  doWarnAt: 5,                        // mg/L abaixo disso = atenção
  doDangerAt: 3                       // mg/L abaixo disso = crítico (pouco O2 pra vida aquática)
};

/* ---------- estado do dashboard ---------- */
const MAX_POINTS = 60;
let lastMessageAt = null;
let demoTimer = null;

const els = {
  connDot: document.getElementById('connDot'),
  connLabel: document.getElementById('connLabel'),
  clock: document.getElementById('clock'),
  configBanner: document.getElementById('configBanner'),
  lastUpdate: document.getElementById('lastUpdate'),
  sourceLabel: document.getElementById('sourceLabel'),
  topicLabel: document.getElementById('topicLabel')
};

els.topicLabel.textContent = CONFIG.topic;

const sensorConfig = {
  turbidity:       { label:'Turbidez', unit:'NTU', decimals:1, color:'#087f73' },
  air_temp:        { label:'Temperatura do ar', unit:'°C', decimals:1, color:'#2478b9' },
  water_temp:      { label:'Temperatura da água', unit:'°C', decimals:1, color:'#13a392' },
  humidity:        { label:'Umidade', unit:'%', decimals:0, color:'#4d8fc5' },
  tds:             { label:'TDS', unit:'ppm', decimals:0, color:'#6c63b5' },
  flow:            { label:'Fluxo', unit:'L/min', decimals:2, color:'#d99520' },
  ph:              { label:'pH', unit:'', decimals:2, color:'#8a5fbf' },
  dissolved_oxygen:{ label:'Oxigênio dissolvido', unit:'mg/L', decimals:1, color:'#2d9b68' }
};

function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

const histories = {};
const charts = {};

Object.keys(sensorConfig).forEach(key => {
  histories[key] = [];
  const c = sensorConfig[key];
  charts[key] = new Chart(document.getElementById('chart-' + key), {
    type: 'line',
    data: {
      labels: [],
      datasets: [{
        data: [],
        borderColor: c.color,
        backgroundColor: c.color + '18',
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 4,
        tension: .35,
        fill: true
      }]
    },
    options: {
      responsive:true,
      maintainAspectRatio:false,
      animation:false,
      interaction: { mode:'index', intersect:false },
      plugins: {
        legend: { display:false },
        tooltip: {
          displayColors:false,
          callbacks: {
            label: ctx => `${ctx.parsed.y.toFixed(c.decimals)} ${c.unit}`
          }
        }
      },
      scales: {
        x: {
          grid: { display:false },
          ticks: { maxTicksLimit:6, color:cssVar('--tick'), font:{size:9} }
        },
        y: {
          grid: { color:cssVar('--grid') },
          ticks: {
            color:cssVar('--tick'), font:{size:9},
            callback: value => Number(value).toFixed(c.decimals)
          }
        }
      }
    }
  });
});

function applyChartTheme() {
  Object.values(charts).forEach(ch => {
    ch.options.scales.x.ticks.color = cssVar('--tick');
    ch.options.scales.y.ticks.color = cssVar('--tick');
    ch.options.scales.y.grid.color = cssVar('--grid');
    ch.update('none');
  });
}
document.getElementById('themeBtn').addEventListener('click', () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('sw-theme', root.dataset.theme); } catch (e) {}
  applyChartTheme();
});

function tickClock() {
  els.clock.textContent = new Date().toLocaleTimeString('pt-BR');
}
setInterval(tickClock, 1000);
tickClock();

setInterval(() => {
  if (!lastMessageAt) return;
  const t = typeof lastMessageAt === 'number' ? lastMessageAt : new Date(lastMessageAt).getTime();
  if (!Number.isFinite(t)) return;
  const secs = Math.max(0, Math.round((Date.now() - t) / 1000));
  const stale = secs > 3600;
  els.lastUpdate.textContent =
    secs < 5 ? 'agora' :
    secs < 60 ? `há ${secs}s` :
    secs < 3600 ? `há ${Math.round(secs/60)} min` :
    secs < 86400 ? `há ${Math.round(secs/3600)} h` :
    new Date(t).toLocaleString('pt-BR', {day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
  els.lastUpdate.style.color = stale ? 'var(--warning)' : '';
  els.lastUpdate.title = stale ? 'Leitura antiga — o dispositivo pode não estar gravando no banco' : '';
}, 1000);

function setConnection(state) {
  els.connDot.className = 'dot' + (state === 'live' || state === 'demo' ? ' live' : '');
  els.connLabel.textContent = {
    connecting:'conectando…',
    live:'recebendo dados',
    offline:'desconectado',
    demo:'modo demonstração'
  }[state] || state;
}

function classifyTurbidity(v) {
  if (v >= CONFIG.turbidityDangerAt) return 'danger';
  if (v >= CONFIG.turbidityWarnAt) return 'alert';
  return '';
}

function classifyTds(v) {
  return v >= CONFIG.tdsWarnAt ? 'alert' : '';
}

function classifyPh(v) {
  if (v < CONFIG.phLow - 1 || v > CONFIG.phHigh + 1) return 'danger';
  if (v < CONFIG.phLow || v > CONFIG.phHigh) return 'alert';
  return '';
}

function classifyDo(v) {
  if (v < CONFIG.doDangerAt) return 'danger';
  if (v < CONFIG.doWarnAt) return 'alert';
  return '';
}

function formatTime(timestamp) {
  if (!timestamp) return new Date().toLocaleTimeString('pt-BR', {hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime())
    ? new Date().toLocaleTimeString('pt-BR', {hour:'2-digit',minute:'2-digit',second:'2-digit'})
    : d.toLocaleTimeString('pt-BR', {hour:'2-digit',minute:'2-digit',second:'2-digit'});
}

function getTimestamp(data) {
  return data.timestamp || data.time || data.datetime || data.dateTime || new Date().toISOString();
}

function addPoint(key, value, timestamp, updateChart=true) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return;
  const c = sensorConfig[key];
  const label = formatTime(timestamp);
  histories[key].push({label, value});
  if (histories[key].length > MAX_POINTS) histories[key].shift();

  if (updateChart) {
    charts[key].data.labels = histories[key].map(p => p.label);
    charts[key].data.datasets[0].data = histories[key].map(p => p.value);
    charts[key].update('none');
  }

  const valueEl = document.getElementById('val-' + key);
  const statusEl = document.getElementById('status-' + key);
  if (valueEl) {
    valueEl.textContent = value.toFixed(c.decimals);
    valueEl.classList.remove('alert','danger');
    const cls = key === 'turbidity' ? classifyTurbidity(value)
              : key === 'tds' ? classifyTds(value)
              : key === 'ph' ? classifyPh(value)
              : key === 'dissolved_oxygen' ? classifyDo(value) : '';
    if (cls) valueEl.classList.add(cls);
    if (statusEl) {
      statusEl.classList.remove('alert','danger');
      if (cls) statusEl.classList.add(cls);
      statusEl.textContent = cls === 'danger' ? 'nível crítico'
                           : cls === 'alert' ? 'acima do limite de atenção'
                           : 'dentro do esperado';
    }
  }
}

function refreshChart(key) {
  charts[key].data.labels = histories[key].map(p => p.label);
  charts[key].data.datasets[0].data = histories[key].map(p => p.value);
  charts[key].update('none');
}

/* ---------- exportação CSV ---------- */
// guarda todas as leituras completas recebidas (chave = timestamp, evita duplicatas)
const allReadings = new Map();

function recordReading(data, timestamp) {
  const t = new Date(timestamp);
  const iso = Number.isNaN(t.getTime()) ? String(timestamp) : t.toISOString();
  const row = { timestamp: iso };
  let has = false;
  Object.keys(sensorConfig).forEach(k => {
    if (typeof data[k] === 'number' && Number.isFinite(data[k])) { row[k] = data[k]; has = true; }
  });
  if (has) allReadings.set(iso, Object.assign(allReadings.get(iso) || {}, row));
}

async function fetchFullHistory() {
  if (!CONFIG.apiUrl) return;
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 15000);
    const resp = await fetch(`${CONFIG.apiUrl}/history?limit=10000`, { signal: ctrl.signal });
    clearTimeout(to);
    if (!resp.ok) return;
    const data = await resp.json();
    normalizeList(data).forEach(item => recordReading(item, getTimestamp(item)));
  } catch (e) { console.warn('Histórico completo indisponível, exportando o que está em memória:', e); }
}

function buildCsv() {
  const keys = Object.keys(sensorConfig);
  const header = ['timestamp', ...keys.map(k => `${k}${sensorConfig[k].unit ? ' (' + sensorConfig[k].unit + ')' : ''}`)];
  const rows = [...allReadings.values()].sort((a, b) => a.timestamp < b.timestamp ? -1 : 1);
  const lines = rows.map(r => [r.timestamp, ...keys.map(k => r[k] === undefined ? '' : r[k])].join(','));
  return { text: '\uFEFF' + [header.join(','), ...lines].join('\r\n'), count: rows.length };
}

document.getElementById('csvBtn').addEventListener('click', async () => {
  const btn = document.getElementById('csvBtn'), label = document.getElementById('csvLabel');
  btn.disabled = true; label.textContent = 'Preparando…';
  await fetchFullHistory();
  const { text, count } = buildCsv();
  if (!count) {
    label.textContent = 'Sem leituras ainda';
  } else {
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    const d = new Date(), p = n => String(n).padStart(2, '0');
    a.href = URL.createObjectURL(blob);
    a.download = `smartwater_leituras_${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    label.textContent = `${count} leituras baixadas`;
  }
  setTimeout(() => { label.textContent = 'Baixar CSV'; btn.disabled = false; }, 2500);
});

function applyReading(data, {append=true}={}) {
  if (!data || typeof data !== 'object') return;
  const timestamp = getTimestamp(data);
  recordReading(data, timestamp);

  Object.keys(sensorConfig).forEach(key => {
    if (typeof data[key] === 'number') addPoint(key, data[key], timestamp, append);
  });

  lastMessageAt = new Date(timestamp).getTime();
  if (!Number.isFinite(lastMessageAt)) lastMessageAt = Date.now();
  els.lastUpdate.textContent = 'agora';
}

function loadHistory(history) {
  if (!Array.isArray(history)) return;
  history.forEach(item => recordReading(item, getTimestamp(item)));
  history.slice(-MAX_POINTS).forEach(item => {
    const timestamp = getTimestamp(item);
    Object.keys(sensorConfig).forEach(key => {
      if (typeof item[key] === 'number') addPoint(key, item[key], timestamp, false);
    });
  });
  Object.keys(charts).forEach(refreshChart);

  if (history.length) {
    const latest = history[history.length - 1];
    applyReading(latest, {append:false});
  }
}

/* ---------- modo demo ---------- */
function startDemoMode() {
  els.configBanner.classList.add('show');
  setConnection('demo');
  els.sourceLabel.textContent = 'dados simulados';

  let t = 0;
  demoTimer = setInterval(() => {
    t++;
    applyReading({
      timestamp: new Date().toISOString(),
      turbidity: 8 + Math.sin(t/6)*6 + Math.random()*2,
      air_temp: 24 + Math.sin(t/20)*1.5,
      water_temp: 21 + Math.cos(t/25)*1,
      humidity: 65 + Math.sin(t/15)*5,
      tds: 220 + Math.sin(t/10)*40,
      flow: Math.max(0, 3.2 + Math.sin(t/8)*1.1),
      ph: 7.2 + Math.sin(t/30)*0.6,
      dissolved_oxygen: 6.5 + Math.sin(t/18)*1.5
    });
  }, 2500);
}

/* ============================================================
   Passo 1 — pegar credenciais temporárias do Cognito Identity Pool
   via chamadas REST simples (GetId / GetCredentialsForIdentity).
   Essas duas chamadas são públicas e não precisam de assinatura.
   ============================================================ */
async function getCognitoCredentials(){
  const base = `https://cognito-identity.${CONFIG.region}.amazonaws.com/`;

  const idResp = await fetch(base, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': 'AWSCognitoIdentityService.GetId'
    },
    body: JSON.stringify({ IdentityPoolId: CONFIG.identityPoolId })
  });
  if (!idResp.ok) throw new Error('Falha no GetId: ' + await idResp.text());
  const { IdentityId } = await idResp.json();

  const credResp = await fetch(base, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': 'AWSCognitoIdentityService.GetCredentialsForIdentity'
    },
    body: JSON.stringify({ IdentityId })
  });
  if (!credResp.ok) throw new Error('Falha no GetCredentialsForIdentity: ' + await credResp.text());
  const { Credentials } = await credResp.json();

  return {
    accessKeyId: Credentials.AccessKeyId,
    secretKey: Credentials.SecretKey,
    sessionToken: Credentials.SessionToken
  };
}

/* ============================================================
   Passo 2 — assinar (SigV4) a URL de WebSocket do AWS IoT Core.
   Implementado com a Web Crypto API nativa do navegador, sem
   biblioteca extra.
   ============================================================ */
function bufferToHex(buffer){
  return [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hmac(keyBytes, msg){
  const key = await crypto.subtle.importKey(
    'raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return new Uint8Array(sig);
}

async function sha256Hex(msg){
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(msg));
  return bufferToHex(hash);
}

async function getSignedWebSocketUrl(creds){
  const service = 'iotdevicegateway';
  const region = CONFIG.region;
  const host = CONFIG.iotEndpoint;

  const now = new Date();
  const amzdate = now.toISOString().replace(/[:-]|\.\d{3}/g, ''); // YYYYMMDDTHHMMSSZ
  const datestamp = amzdate.slice(0, 8);

  const algorithm = 'AWS4-HMAC-SHA256';
  const credentialScope = `${datestamp}/${region}/${service}/aws4_request`;

  let canonicalQuerystring = 'X-Amz-Algorithm=AWS4-HMAC-SHA256';
  canonicalQuerystring += '&X-Amz-Credential=' + encodeURIComponent(`${creds.accessKeyId}/${credentialScope}`);
  canonicalQuerystring += '&X-Amz-Date=' + amzdate;
  canonicalQuerystring += '&X-Amz-SignedHeaders=host';

  const payloadHash = await sha256Hex('');
  const canonicalRequest = `GET\n/mqtt\n${canonicalQuerystring}\nhost:${host}\n\nhost\n${payloadHash}`;
  const stringToSign = `${algorithm}\n${amzdate}\n${credentialScope}\n${await sha256Hex(canonicalRequest)}`;

  const kDate = await hmac(new TextEncoder().encode('AWS4' + creds.secretKey), datestamp);
  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, service);
  const kSigning = await hmac(kService, 'aws4_request');
  const signature = bufferToHex(await hmac(kSigning, stringToSign));

  canonicalQuerystring += '&X-Amz-Signature=' + signature;

  if (creds.sessionToken){
    canonicalQuerystring += '&X-Amz-Security-Token=' + encodeURIComponent(creds.sessionToken);
  }

  return `wss://${host}/mqtt?${canonicalQuerystring}`;
}

/* ============================================================
   Passo 3 — conectar de fato via mqtt.js usando a URL assinada
   ============================================================ */
async function startLiveMode(){
  setConnection('connecting');

  let creds;
  try {
    creds = await getCognitoCredentials();
  } catch (e) {
    console.error('Erro ao obter credenciais Cognito:', e);
    setConnection('offline');
    return;
  }

  let url;
  try {
    url = await getSignedWebSocketUrl(creds);
  } catch (e) {
    console.error('Erro ao assinar URL do WebSocket:', e);
    setConnection('offline');
    return;
  }

  const client = mqtt.connect(url, {
    clientId: 'dashboard-' + Math.floor(Math.random() * 1e6),
    protocolVersion: 4,
    reconnectPeriod: 4000
  });

  client.on('connect', () => {
    setConnection('live');
    client.subscribe(CONFIG.topic);
  });

  client.on('message', (topic, payload) => {
    try {
      const data = JSON.parse(payload.toString());
      applyReading(data);
    } catch (e) {
      console.error('Payload inválido recebido:', payload.toString());
    }
  });

  client.on('close', () => setConnection('offline'));
  client.on('error', (e) => { console.error('Erro MQTT:', e); setConnection('offline'); });
}

/* ---------- histórico + última leitura ---------- */

// Converte {"N":"12.3"} / {"S":"x"} (formato bruto do DynamoDB) em valores simples.
function unmarshal(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const k = Object.keys(v);
    if (k.length === 1) {
      if (k[0] === 'N') return Number(v.N);
      if (k[0] === 'S') return v.S;
      if (k[0] === 'BOOL') return v.BOOL;
      if (k[0] === 'M') return normalizeItem(v.M);
    }
  }
  return v;
}

// Deixa cada leitura no formato que o dashboard espera:
// números de verdade (aceita "12.3" em texto) e timestamp válido.
function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const item = {};
  Object.keys(raw).forEach(k => { item[k] = unmarshal(raw[k]); });
  Object.keys(sensorConfig).forEach(k => {
    if (typeof item[k] === 'string' && item[k].trim() !== '' && Number.isFinite(Number(item[k]))) item[k] = Number(item[k]);
  });
  let ts = item.timestamp ?? item.time ?? item.datetime ?? item.dateTime;
  if (typeof ts === 'string' && /^\d+(\.\d+)?$/.test(ts)) ts = Number(ts);
  if (typeof ts === 'number') ts = ts < 1e11 ? ts * 1000 : ts;   // segundos -> milissegundos
  if (ts !== undefined) { const d = new Date(ts); if (!Number.isNaN(d.getTime())) item.timestamp = d.toISOString(); }
  return item;
}

// Aceita array puro ou embrulhado: {Items:[...]}, {items:[...]}, {data:[...]}, {body:"[...]"} etc.
function extractList(payload) {
  if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch (e) { return []; } }
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    for (const k of ['Items', 'items', 'data', 'history', 'readings', 'body', 'Item', 'item']) {
      if (payload[k] !== undefined) {
        const r = extractList(payload[k]);
        if (r.length) return r;
      }
    }
    if (Object.keys(sensorConfig).some(k => k in payload)) return [payload]; // objeto único
  }
  return [];
}

function normalizeList(payload) {
  return extractList(payload)
    .map(normalizeItem)
    .filter(it => it && Object.keys(sensorConfig).some(k => typeof it[k] === 'number'))
    .sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0));
}

function setApiStatus(txt, err) {
  const el = document.getElementById('apiStatus');
  if (!el) return;
  el.textContent = 'build 2026-10-08 · API: ' + txt;
  el.classList.toggle('err', !!err);
}

function showApiProblem(msg) {
  setApiStatus(msg.replace(/<[^>]+>/g, ''), true);
  console.warn('[SmartWater] ' + msg);
  els.configBanner.innerHTML = '⚠ ' + msg;
  els.configBanner.classList.add('show');
  els.sourceLabel.textContent = 'API indisponível';
}

async function loadPersistedData() {
  if (!CONFIG.apiUrl) return false;
  let ok = false;

  try {
    const histResp = await fetch(`${CONFIG.apiUrl}/history?limit=${MAX_POINTS}`);
    if (!histResp.ok) throw new Error('HTTP ' + histResp.status);
    const raw = await histResp.json();
    const history = normalizeList(raw);
    console.log('[SmartWater] /history:', history.length, 'leituras úteis (resposta bruta abaixo)', raw);
    if (history.length) { loadHistory(history); ok = true; setApiStatus('/history ok (' + history.length + ' leituras)'); }
    else showApiProblem('A API <b>/history</b> respondeu, mas nenhuma leitura reconhecível foi encontrada. Abra o console (F12) para ver a resposta.');
  } catch (e) {
    showApiProblem(e instanceof TypeError
      ? 'Não foi possível acessar a API <b>/history</b> — provavelmente falta <b>CORS</b> no API Gateway/Lambda (veja o console, F12).'
      : 'Erro na API <b>/history</b>: ' + e.message);
  }

  try {
    const latestResp = await fetch(`${CONFIG.apiUrl}/latest`);
    if (!latestResp.ok) throw new Error('HTTP ' + latestResp.status);
    const raw = await latestResp.json();
    const list = normalizeList(raw);
    const latest = list[list.length - 1];
    console.log('[SmartWater] /latest:', latest, '(resposta bruta abaixo)', raw);
    if (latest) {
      const hasHistory = Object.values(histories).some(arr => arr.length > 0);
      applyReading(latest, {append:!hasHistory});
      els.sourceLabel.textContent = 'última leitura salva';
      setApiStatus((ok ? '/history ok, ' : '/history sem dados, ') + '/latest ok (' + (latest.timestamp || 's/ horário') + ')', !ok);
      return true;
    }
  } catch (e) {
    console.warn('Última leitura indisponível:', e);
    if (!ok) showApiProblem(e instanceof TypeError
      ? 'Não foi possível acessar a API <b>/latest</b> — provavelmente falta <b>CORS</b> (veja o console, F12).'
      : 'Erro na API <b>/latest</b>: ' + e.message);
  }
  return ok;
}

/* ---------- inicialização ---------- */
if (!CONFIG.identityPoolId || !CONFIG.iotEndpoint) {
  startDemoMode();
} else {
  loadPersistedData().finally(() => {
    startLiveMode();
  });
}

/* ---------- cards expansíveis ---------- */
function toggleCard(card) {
  const open = !card.classList.contains('expanded');
  document.querySelectorAll('.sensor-card.expanded').forEach(c => {
    c.classList.remove('expanded');
    c.setAttribute('aria-expanded', 'false');
  });
  if (!open) return;
  card.classList.add('expanded');
  card.setAttribute('aria-expanded', 'true');
  const chart = charts[card.dataset.key];
  // o painel anima a altura; redimensiona durante e após a transição
  const fit = () => { chart.resize(); chart.update('none'); };
  fit();
  setTimeout(fit, 320);
  setTimeout(() => card.scrollIntoView({behavior:'smooth', block:'nearest'}), 50);
}

document.querySelectorAll('.sensor-card').forEach(card => {
  card.addEventListener('click', () => toggleCard(card));
  card.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCard(card); }
  });
});
