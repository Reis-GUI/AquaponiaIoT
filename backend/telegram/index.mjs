// Lambda (Node.js 20) — alerta no Telegram quando um sensor atinge nível CRÍTICO.
//
// Acionada por uma regra do AWS IoT Core (SELECT * FROM 'smartwater/telemetry'):
// o evento recebido é o próprio JSON publicado pelo ESP32.
//
// Anti-spam:
//   - avisa quando o sensor entra em nível crítico;
//   - enquanto continuar crítico, só repete a cada COOLDOWN_MIN minutos;
//   - quando volta ao normal, manda um aviso de "normalizado" (SEND_RECOVERY=false desliga).
// O estado de cada sensor fica numa tabela DynamoDB pequena (STATE_TABLE).
//
// Variáveis de ambiente:
//   TELEGRAM_BOT_TOKEN   (obrigatória) token do bot (@BotFather)
//   TELEGRAM_CHAT_ID     (obrigatória) id do grupo (número negativo, ex.: -100XXXXXXXXXX)
//   STATE_TABLE          tabela de estado (padrão SmartWaterAlertState, chave de partição "id" String)
//   COOLDOWN_MIN         minutos entre repetições do mesmo alerta (padrão 30)
//   SEND_RECOVERY        "false" para não avisar quando normalizar (padrão: avisa)
//   TURBIDITY_CRIT       turbidez crítica, NTU  (padrão 30)   -> crítico se >= valor
//   DO_CRIT              oxigênio dissolvido, mg/L (padrão 3) -> crítico se <  valor
//   PH_LOW_CRIT          pH mínimo crítico (padrão 5.5)       -> crítico se <  valor
//   PH_HIGH_CRIT         pH máximo crítico (padrão 9.5)       -> crítico se >  valor
//
// Permissões da role da função: dynamodb:GetItem e dynamodb:PutItem na tabela de estado.

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const num = (v, fallback) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : fallback;
};

const CFG = {
  token: process.env.TELEGRAM_BOT_TOKEN,
  chatId: process.env.TELEGRAM_CHAT_ID,
  stateTable: process.env.STATE_TABLE || "SmartWaterAlertState",
  cooldownMs: num(process.env.COOLDOWN_MIN, 30) * 60 * 1000,
  recovery: process.env.SEND_RECOVERY !== "false",
  turbidityCrit: num(process.env.TURBIDITY_CRIT, 30),
  doCrit: num(process.env.DO_CRIT, 3),
  phLowCrit: num(process.env.PH_LOW_CRIT, 5.5),
  phHighCrit: num(process.env.PH_HIGH_CRIT, 9.5),
};

// check(valor, cfg) devolve o motivo (texto) se estiver crítico, ou null se estiver ok.
const SENSORS = {
  turbidity: {
    label: "Turbidez", unit: "NTU", decimals: 1,
    check: (v, c) => (v >= c.turbidityCrit ? `acima do limite crítico (≥ ${c.turbidityCrit} NTU)` : null),
  },
  dissolved_oxygen: {
    label: "Oxigênio dissolvido", unit: "mg/L", decimals: 1,
    check: (v, c) => (v < c.doCrit ? `abaixo do limite crítico (< ${c.doCrit} mg/L)` : null),
  },
  ph: {
    label: "pH", unit: "", decimals: 2,
    check: (v, c) =>
      v < c.phLowCrit ? `ácido demais (< ${c.phLowCrit})`
      : v > c.phHighCrit ? `alcalino demais (> ${c.phHighCrit})`
      : null,
  },
};

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmt = (key, v) => `${v.toFixed(SENSORS[key].decimals)}${SENSORS[key].unit ? " " + SENSORS[key].unit : ""}`;
const brTime = (ms, opts) =>
  new Date(ms).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", ...opts });

/**
 * Função pura: decide o que enviar e qual passa a ser o novo estado.
 * state = { sensors: { <sensor>: { status, lastAlertAt, alerted, since } } }
 */
export function evaluate(reading, state, now, cfg = CFG) {
  const prevSensors = state?.sensors || {};
  const next = { ...prevSensors };
  const alerts = [];
  const recoveries = [];

  for (const [key, def] of Object.entries(SENSORS)) {
    const v = reading[key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;   // leitura ausente: mantém o estado
    const prev = prevSensors[key] || { status: "ok" };
    const reason = def.check(v, cfg);

    if (reason) {
      const since = prev.status === "critical" ? prev.since : now;
      if (now - (prev.lastAlertAt || 0) >= cfg.cooldownMs) {
        alerts.push({ key, value: v, reason });
        next[key] = { status: "critical", lastAlertAt: now, alerted: true, since };
      } else {
        next[key] = { ...prev, status: "critical", since };
      }
    } else if (prev.status === "critical") {
      if (prev.alerted && cfg.recovery) recoveries.push({ key, value: v, since: prev.since });
      next[key] = { status: "ok", lastAlertAt: prev.lastAlertAt || 0, alerted: false };
    }
  }

  const changed = JSON.stringify(next) !== JSON.stringify(prevSensors);
  return { alerts, recoveries, state: { sensors: next }, changed };
}

export function buildMessages(reading, alerts, recoveries, now) {
  const when = Number.isFinite(reading.timestamp) ? reading.timestamp : now;
  const device = esc(reading.device_id || "dispositivo");
  const footer = `\n🕒 ${brTime(when)} (Brasília)\n📟 ${device}`;
  const out = [];

  if (alerts.length) {
    const lines = alerts.map(a => `• <b>${SENSORS[a.key].label}</b>: ${esc(fmt(a.key, a.value))} — ${esc(a.reason)}`);
    out.push(`🚨 <b>SmartWater — NÍVEL CRÍTICO</b>\n\n${lines.join("\n")}\n${footer}`);
  }
  if (recoveries.length) {
    const lines = recoveries.map(r =>
      `• <b>${SENSORS[r.key].label}</b> voltou ao normal: ${esc(fmt(r.key, r.value))}` +
      (r.since ? ` (crítico desde ${brTime(r.since, { hour: "2-digit", minute: "2-digit" })})` : ""));
    out.push(`✅ <b>SmartWater — normalizado</b>\n\n${lines.join("\n")}\n${footer}`);
  }
  return out;
}

async function sendTelegram(text) {
  const resp = await fetch(`https://api.telegram.org/bot${CFG.token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: CFG.chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) throw new Error(`Telegram respondeu HTTP ${resp.status}: ${await resp.text()}`);
}

export async function measurementLimits(ddb, GetCommand, defaults) {
  try {
    const { Item } = await ddb.send(new GetCommand({
      TableName: "smartwater-v2-Table-FCN4TJ5WMR1W",
      Key: { pk: "CONFIG#aquaponia-utfpr", sk: "esp32-smartwater" },
      ProjectionExpression: "settings",
      ConsistentRead: true
    }));
    if (!Item) return defaults;
    const s = JSON.parse(Item.settings);
    const limits = { turbidityCrit: s.turbidity_critical, doCrit: s.od_critical,
      phLowCrit: s.ph_critical_low, phHighCrit: s.ph_critical_high };
    if (!Object.values(limits).every(Number.isFinite) ||
        !(0 <= limits.phLowCrit && limits.phLowCrit < limits.phHighCrit && limits.phHighCrit <= 14 &&
          0 <= limits.doCrit && limits.doCrit <= 30 && 0 <= limits.turbidityCrit && limits.turbidityCrit <= 10000))
      throw new Error("InvalidLimits");
    return { ...defaults, ...limits };
  } catch (err) {
    console.warn("Using original alert thresholds", err.name);
    return defaults;
  }
}

export const handler = async (event) => {
  if (!CFG.token || !CFG.chatId) throw new Error("Defina TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID nas variáveis de ambiente.");
  const reading = typeof event === "string" ? JSON.parse(event) : event;
  const now = Date.now();

  const got = await ddb.send(new GetCommand({ TableName: CFG.stateTable, Key: { id: "state" } }));
  const { alerts, recoveries, state, changed } = evaluate(reading, got.Item, now, await measurementLimits(ddb, GetCommand, CFG));

  // Envia primeiro; só grava o novo estado se o envio deu certo.
  // Se o Telegram falhar, a função dá erro e o Lambda tenta de novo (o estado antigo continua valendo).
  for (const text of buildMessages(reading, alerts, recoveries, now)) await sendTelegram(text);

  if (changed) {
    await ddb.send(new PutCommand({ TableName: CFG.stateTable, Item: { id: "state", ...state, updatedAt: now } }));
  }
  console.log(JSON.stringify({ alerts: alerts.map(a => a.key), recoveries: recoveries.map(r => r.key), changed }));
  return { ok: true };
};
