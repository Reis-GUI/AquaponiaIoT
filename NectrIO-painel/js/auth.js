const settings = window.SMARTWATER || {};
const sessionPanel = document.getElementById('sessionPanel');
const dashboard = document.querySelector('.wrap');
const message = document.getElementById('sessionMessage');
const loginButton = document.getElementById('loginBtn');
const logoutButton = document.getElementById('logoutBtn');
const redirectUri = new URL('/', location.origin).href;
const transactionKey = 'smartwater-login';
const enrollForm = document.getElementById('enrollPanel');
const loginPanel = document.getElementById('loginPanel');
const signupButton = document.getElementById('showEnroll');
let accessToken;
let refreshTimer;

function showAuthPage(signup) {
  loginPanel.hidden = signup;
  enrollForm.hidden = !signup;
  document.getElementById('heroTitle').textContent = signup
    ? 'Conecte-se ao seu projeto.' : 'A qualidade da água, em um só lugar.';
}

signupButton.addEventListener('click', () => {
  showAuthPage(true);
  document.getElementById('enrollEmail').focus();
});
document.getElementById('showLogin').addEventListener('click', () => {
  showAuthPage(false);
  loginButton.focus();
});

enrollForm.addEventListener('submit', async event => {
  event.preventDefault();
  const output = document.getElementById('enrollMessage');
  const button = enrollForm.querySelector('button');
  const email = document.getElementById('enrollEmail').value.trim();
  const projectId = document.getElementById('enrollCode').value.trim();
  output.textContent = 'Enviando…';
  button.disabled = true;
  try {
    const response = await fetch(settings.apiUrl + '/enroll', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({email, projectId}),
      signal: AbortSignal.timeout(20000)
    });
    const result = await response.json();
    output.textContent = result.message || 'Cadastro indisponível. Tente novamente mais tarde.';
    if (response.ok) enrollForm.reset();
  } catch {
    output.textContent = 'Cadastro indisponível. Tente novamente mais tarde.';
  } finally {
    button.disabled = false;
  }
});

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function showSession(text) {
  clearTimeout(refreshTimer);
  accessToken = undefined;
  dashboard.hidden = true;
  logoutButton.hidden = true;
  sessionPanel.hidden = false;
  showAuthPage(false);
  message.textContent = text;
}

async function tokenRequest(body) {
  const result = await fetch(settings.cognitoUrl + '/oauth2/token', {
    method: 'POST', body, signal: AbortSignal.timeout(15000)
  });
  if (!result.ok) throw new Error('Não foi possível obter uma sessão do Cognito.');
  return result.json();
}

function setTokens(tokens, refreshToken = tokens.refresh_token) {
  accessToken = tokens.access_token;
  refreshTimer = setTimeout(async () => {
    if (!refreshToken) {
      showSession('Sessão expirada. Entre novamente.');
      return;
    }
    try {
      const body = new URLSearchParams({
        grant_type: 'refresh_token', client_id: settings.clientId, refresh_token: refreshToken
      });
      const renewed = await tokenRequest(body);
      if (accessToken) setTokens(renewed, renewed.refresh_token || refreshToken);
    } catch {
      if (accessToken) showSession('Sessão expirada. Entre novamente.');
    }
  }, Math.max(0, Number(tokens.expires_in) - 60) * 1000);
}

loginButton.addEventListener('click', async () => {
  loginButton.disabled = true;
  try {
    const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
    const verifier = random();
    const state = random();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    sessionStorage.setItem(transactionKey, JSON.stringify({verifier, state, started: Date.now()}));
    const params = new URLSearchParams({
      response_type: 'code', client_id: settings.clientId, redirect_uri: redirectUri, scope: 'openid',
      state, code_challenge_method: 'S256', code_challenge: base64url(new Uint8Array(digest))
    });
    location.assign(settings.cognitoUrl + '/oauth2/authorize?' + params);
  } catch {
    showSession('Não foi possível iniciar o login.');
    loginButton.disabled = false;
  }
});

logoutButton.addEventListener('click', () => {
  showSession('Encerrando sessão…');
  const params = new URLSearchParams({client_id: settings.clientId, logout_uri: redirectUri});
  location.replace(settings.cognitoUrl + '/logout?' + params);
});

async function apiFetch(path, options = {}) {
  if (!accessToken) throw new Error('Entre para acessar o painel.');
  const result = await fetch(settings.apiUrl + path, {
    ...options,
    headers: {...options.headers, Authorization: 'Bearer ' + accessToken},
    cache: 'no-store',
    signal: AbortSignal.timeout(15000)
  });
  if (result.status === 401) showSession('Sessão expirada. Entre novamente.');
  if (result.status === 403 && !path.startsWith('/settings') && !path.startsWith('/users')) showSession('A conta precisa estar vinculada a um local. Fale com o administrador.');
  if (!result.ok) {
    const detail = await result.json().catch(() => ({}));
    throw Object.assign(new Error(detail.error || 'HTTP ' + result.status), {status: result.status});
  }
  return result.json();
}

async function openSession() {
  if (!settings.apiUrl || !settings.cognitoUrl || !settings.clientId) {
    showSession('Configure a publicação do painel.');
    loginButton.disabled = true;
    signupButton.disabled = true;
    return;
  }
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return;
  history.replaceState(null, '', redirectUri);
  loginButton.disabled = true;
  try {
    const transaction = JSON.parse(sessionStorage.getItem(transactionKey));
    sessionStorage.removeItem(transactionKey);
    if (!transaction || params.has('error') || transaction.state !== params.get('state')
        || Date.now() - transaction.started > 600000) {
      throw new Error('Resposta de login inválida ou vencida.');
    }
    const body = new URLSearchParams({
      grant_type: 'authorization_code', client_id: settings.clientId, redirect_uri: redirectUri,
      code: params.get('code'), code_verifier: transaction.verifier
    });
    setTokens(await tokenRequest(body));
    const account = await apiFetch('/me');
    document.getElementById('tenantLabel').textContent = account.tenant === 'aquaponia-utfpr'
      ? 'Aquaponia UTFPR' : account.tenant;
    sessionPanel.hidden = true;
    dashboard.hidden = false;
    logoutButton.hidden = false;
    await measurement.load();
    void refreshLed();
    await updateTelemetry();
  } catch (error) {
    if (accessToken || message.textContent === 'Entre para acessar seu local monitorado.') {
      showSession(error.message);
    }
  } finally {
    loginButton.disabled = false;
  }
}

window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});
