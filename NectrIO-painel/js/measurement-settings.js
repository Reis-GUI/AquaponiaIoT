const measurement = (() => {
  const defaults = {
    publish_interval_ms: 30000, poll_interval_ms: 10000, stale_after_ms: 3600000,
    od_warning: 5, od_critical: 3, ph_warning_low: 6.5, ph_warning_high: 8.5,
    ph_critical_low: 5.5, ph_critical_high: 9.5, tds_warning: 500,
    turbidity_warning: 15, turbidity_critical: 30,
    ph_reference_1: 7, ph_voltage_1_mv: 2211.2, ph_reference_2: 4, ph_voltage_2_mv: 2353,
    od_reference_mv: 193.7, od_reference_c: 23.94
  };
  const units = [['1000', 'segundos'], ['60000', 'minutos'], ['3600000', 'horas'], ['86400000', 'dias']];
  const groups = [
    {title: 'Intervalos', description: 'A aquisição e o envio usam um intervalo comum para todos os sensores. O atraso considera, no mínimo, esse intervalo mais uma margem de transmissão.', fields: [
      ['publish_interval_ms', 'Aquisição e envio pelo ESP32', 'time'],
      ['poll_interval_ms', 'Atualização do painel', 'time'],
      ['stale_after_ms', 'Considerar dados desatualizados após', 'time']
    ]},
    {title: 'Limites de alerta', description: 'Os mesmos limites são compartilhados pelo painel e pelo serviço de alertas. Leituras indisponíveis não representam normalização.', fields: [
      ['od_warning', 'Oxigênio: atenção abaixo de (mg/L)', 0, 30],
      ['od_critical', 'Oxigênio: crítico abaixo de (mg/L)', 0, 30],
      ['ph_warning_low', 'pH: atenção abaixo de', 0, 14],
      ['ph_warning_high', 'pH: atenção acima de', 0, 14],
      ['ph_critical_low', 'pH: crítico abaixo de', 0, 14],
      ['ph_critical_high', 'pH: crítico acima de', 0, 14],
      ['tds_warning', 'TDS: atenção a partir de (ppm)', 0, 100000],
      ['turbidity_warning', 'Turbidez: atenção a partir de (NTU)', 0, 10000],
      ['turbidity_critical', 'Turbidez: crítico a partir de (NTU)', 0, 10000]
    ]},
    {title: 'Calibração das sondas', description: 'Informe os pontos obtidos na aferição física com as soluções e condições de referência. A alteração será aplicada às próximas leituras, preservando o histórico.', fields: [
      ['ph_reference_1', 'pH: referência do ponto 1', 0, 14],
      ['ph_voltage_1_mv', 'pH: tensão no ponto 1 (mV)', 0, 3300],
      ['ph_reference_2', 'pH: referência do ponto 2', 0, 14],
      ['ph_voltage_2_mv', 'pH: tensão no ponto 2 (mV)', 0, 3300],
      ['od_reference_mv', 'Oxigênio: tensão de referência (mV)', 0, 3300],
      ['od_reference_c', 'Oxigênio: temperatura de referência (°C)', 0, 40]
    ]}
  ];
  const el = id => document.getElementById(id);
  const dialog = el('measurementDialog');
  const confirm = el('measurementConfirm');
  const fields = el('measurementFields');
  const inputs = new Map();
  let current = {...defaults};
  let version = 0;
  let draftVersion = 0;
  let reported = null;
  let canEdit = false;
  let available = false;
  let saving = false;
  let loading = null;
  let lastLoaded = 0;

  for (const group of groups) {
    const section = document.createElement('section');
    section.className = 'settings-group';
    const heading = document.createElement('h3');
    heading.textContent = group.title;
    const description = document.createElement('p');
    description.textContent = group.description;
    const grid = document.createElement('div');
    grid.className = 'settings-grid';
    for (const [key, name, type, maximum] of group.fields) {
      const label = document.createElement('label');
      label.htmlFor = 'setting-' + key;
      const caption = document.createElement('span');
      caption.textContent = name;
      const row = document.createElement('span');
      row.className = 'setting-input-row';
      const input = document.createElement('input');
      input.type = 'number'; input.step = 'any'; input.required = true;
      input.id = 'setting-' + key;
      if (type !== 'time') {input.min = type; input.max = maximum;}
      else input.min = '.001';
      row.append(input);
      let unit;
      if (type === 'time') {
        unit = document.createElement('select');
        unit.setAttribute('aria-label', 'Unidade de ' + name.toLowerCase());
        for (const [value, text] of units) {
          const option = document.createElement('option'); option.value = value; option.textContent = text;
          unit.append(option);
        }
        row.append(unit);
      }
      inputs.set(key, {input, unit});
      label.append(caption, row); grid.append(label);
    }
    section.append(heading, description, grid); fields.append(section);
  }

  function setEditable() {
    fields.disabled = saving || !!loading || !available || !canEdit;
    el('measurementSave').disabled = fields.disabled;
    el('measurementConfirmSave').disabled = fields.disabled;
    el('measurementClose').disabled = saving;
    el('measurementSave').textContent = saving ? 'Salvando…' : 'Salvar configurações';
  }

  function fill() {
    for (const [key, {input, unit}] of inputs) {
      if (unit) {
        const selected = [...units].reverse().find(([factor]) => current[key] >= Number(factor) && current[key] % Number(factor) === 0) || units[0];
        unit.value = selected[0]; input.value = current[key] / Number(selected[0]);
      } else input.value = current[key];
    }
    draftVersion = version;
    el('measurementError').textContent = '';
  }

  function apply(result) {
    if (!result?.settings || !Number.isInteger(result.version) ||
        Object.keys(defaults).some(key => !Number.isFinite(result.settings[key]))) {
      throw new Error('A API retornou uma configuração inválida.');
    }
    current = {...result.settings}; version = result.version; reported = result.reported;
    el('usersButton').hidden = result.role !== 'admin';
    canEdit = result.canEdit === true; available = true;
    const status = version === 0 ? 'Confira os valores iniciais antes do primeiro envio ao ESP32.'
      : result.deviceSynced ? 'Configuração salva'
      : 'Configuração salva na nuvem. Aguardando confirmação do ESP32.';
    el('measurementState').textContent = status;
    el('measurementNotice').textContent = status + (canEdit ? '' : ' Sua conta tem acesso somente à consulta dos parâmetros.');
    window.dispatchEvent(new Event('measurement-settings-changed'));
  }

  async function load() {
    if (loading) return loading;
    loading = (async () => {
      try { apply(await apiFetch('/settings')); }
      catch (error) {
        el('usersButton').hidden = true;
        available = false; canEdit = false;
        const message = error.status === 404
          ? 'A configuração remota ainda não está disponível na API deste projeto.'
          : 'Não foi possível carregar a configuração. Feche a janela e tente novamente.';
        el('measurementState').textContent = message;
        el('measurementNotice').textContent = message;
      } finally {lastLoaded = Date.now(); loading = null; setEditable();}
    })();
    setEditable();
    return loading;
  }

  async function open() {
    dialog.showModal(); document.body.classList.add('settings-open');
    el('measurementNotice').textContent = 'Carregando configurações…';
    await load();
    if (dialog.open) {
      fill(); setEditable();
      dialog.querySelector('.settings-body').scrollTop = 0;
      el('measurementClose').focus({preventScroll: true});
    }
  }

  function close() {
    confirm.close(); dialog.close(); document.body.classList.remove('settings-open');
    el('measurementButton').focus();
  }

  function requestClose() {
    if (!saving && !confirm.open) confirm.showModal();
  }

  function collect() {
    const values = {};
    for (const [key, {input, unit}] of inputs) {
      const value = input.valueAsNumber * (unit ? Number(unit.value) : 1);
      if (!Number.isFinite(value)) throw new Error('Preencha todos os parâmetros com números válidos.');
      if (unit && Math.abs(value - Math.round(value)) > .000001) throw new Error('Os intervalos precisam corresponder a um número inteiro de milissegundos.');
      values[key] = unit ? Math.round(value) : value;
    }
    for (const [key, min, max, label] of [['publish_interval_ms', 5000, 86400000, 'aquisição e envio (de 5 segundos a 24 horas)'], ['poll_interval_ms', 1000, 3600000, 'atualização do painel (de 1 segundo a 1 hora)'], ['stale_after_ms', 1000, 604800000, 'dados desatualizados (de 1 segundo a 7 dias)']]) {
      if (values[key] < min || values[key] > max) throw new Error(`Intervalo inválido para ${label}.`);
    }
    if (!(values.od_critical < values.od_warning)) throw new Error('O limite crítico de oxigênio deve ser menor que o limite de atenção.');
    if (!(values.ph_critical_low < values.ph_warning_low && values.ph_warning_low < values.ph_warning_high && values.ph_warning_high < values.ph_critical_high)) throw new Error('Os quatro limites de pH devem estar em ordem crescente.');
    if (!(values.turbidity_warning < values.turbidity_critical)) throw new Error('O limite de atenção de turbidez deve ser menor que o crítico.');
    if (values.tds_warning <= 0 || values.od_reference_mv <= 0) throw new Error('O limite de TDS e a tensão de referência de oxigênio devem ser maiores que zero.');
    if (Math.abs(values.ph_reference_1 - values.ph_reference_2) < .01 || Math.abs(values.ph_voltage_1_mv - values.ph_voltage_2_mv) < 1) throw new Error('Os pontos de pH devem ter referências diferentes e tensões separadas por pelo menos 1 mV.');
    return values;
  }

  el('measurementButton').addEventListener('click', open);
  el('measurementClose').addEventListener('click', requestClose);
  dialog.addEventListener('cancel', event => {event.preventDefault(); requestClose();});
  confirm.addEventListener('cancel', event => {event.preventDefault(); confirm.close();});
  el('measurementContinue').addEventListener('click', () => confirm.close());
  el('measurementDiscard').addEventListener('click', close);
  el('measurementConfirmSave').addEventListener('click', () => {confirm.close(); el('measurementForm').requestSubmit();});
  el('measurementForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !available || !canEdit || loading) return;
    let settings;
    try {settings = collect();}
    catch (error) {el('measurementError').textContent = error.message; return;}
    saving = true; setEditable(); el('measurementError').textContent = '';
    try {
      apply(await apiFetch('/settings', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({baseVersion: draftVersion, settings})}));
      lastLoaded = Date.now(); close();
    } catch (error) {
      el('measurementError').textContent = error.message || 'Não foi possível salvar. Suas alterações continuam nesta janela.';
    } finally {saving = false; setEditable();}
  });

  return {
    get values() {return current;}, load,
    async refreshIfDue() {if (!dialog.open && !saving && Date.now() - lastLoaded >= 30000) await load();},
    staleAfter() {
      const interval = Math.max(current.publish_interval_ms, reported?.settings?.publish_interval_ms || 0);
      return Math.max(current.stale_after_ms, interval + Math.max(60000, current.poll_interval_ms * 2, interval * .1));
    },
    level(key, value) {
      if (!Number.isFinite(value)) return '';
      if (key === 'dissolved_oxygen') return value < current.od_critical ? 'danger' : value < current.od_warning ? 'warn' : 'good';
      if (key === 'ph') return value < current.ph_critical_low || value > current.ph_critical_high ? 'danger' : value < current.ph_warning_low || value > current.ph_warning_high ? 'warn' : 'good';
      if (key === 'tds') return value >= current.tds_warning ? 'warn' : 'good';
      if (key === 'turbidity') return value >= current.turbidity_critical ? 'danger' : value >= current.turbidity_warning ? 'warn' : 'good';
      return '';
    }
  };
})();
