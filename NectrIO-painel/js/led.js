const ledPanel = document.getElementById('ledPanel');
const ledButton = document.getElementById('ledButton');
const ledStatus = document.getElementById('ledStatus');
let ledState = null;
let ledPending = null;
let ledTimer;
let ledFeedback = '';

function ledOnline() {
  return ledState && Date.now() - ledState.receivedAt < 45000;
}

function renderLed() {
  ledButton.textContent = ledState?.on ? 'Desligar LED' : 'Ligar LED';
  ledButton.disabled = !ledOnline() || !!ledPending;
  ledStatus.textContent = ledFeedback || (ledOnline()
    ? (ledState.on ? 'LED ligado' : 'LED desligado')
    : 'ESP32 sem confirmação recente');
}

async function refreshLed() {
  if (!accessToken) return;
  try {
    const {state} = await apiFetch('/led');
    ledState = state;
    ledPanel.hidden = false;
    if (ledPending?.id && ledPending.id === state?.id) {
      ledFeedback = '';
      ledPending = null;
    } else if (ledPending?.deadline && Date.now() >= ledPending.deadline) {
      ledFeedback = 'Comando sem confirmação. Confira o ESP32 e tente novamente.';
      ledPending = null;
    }
  } catch (error) {
    if (error.status === 404) {
      ledPanel.hidden = true;
      return;
    }
    ledState = null;
    if (ledPending?.deadline && Date.now() >= ledPending.deadline) {
      ledPending = null;
      ledFeedback = 'Comando sem confirmação. Tente novamente.';
    }
  }
  renderLed();
  if (accessToken) ledTimer = setTimeout(refreshLed, ledPending ? 1000 : 5000);
}

ledButton.addEventListener('click', async () => {
  if (!ledOnline() || ledPending) return;
  const on = !ledState.on;
  ledPending = {};
  ledFeedback = 'Aguardando confirmação do ESP32…';
  renderLed();
  try {
    const {id} = await apiFetch('/led', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({on})
    });
    ledPending = {id, deadline: Date.now() + 10000};
  } catch {
    ledPending = null;
    ledFeedback = 'Não foi possível enviar o comando.';
  }
  clearTimeout(ledTimer);
  void refreshLed();
});
