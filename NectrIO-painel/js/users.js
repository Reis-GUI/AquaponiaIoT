(() => {
  const el = id => document.getElementById(id);
  const dialog = el('usersDialog'), list = el('userList'), search = el('userSearch');
  const status = el('usersStatus'), save = el('usersSave'), close = el('usersClose');
  const labels = {visitor:'Visitante', operator:'Operador', admin:'Administrador'};
  let rows = [], busy = false, generation = 0;
  const dirty = () => rows.filter(r => r.select.value !== r.user.role);
  function summarize() {
    const count = dirty().length;
    save.disabled = busy || !count;
    status.textContent = count ? 'Alterações pendentes (' + count + ')' : 'Contas encontradas (' + rows.filter(r => !r.line.hidden).length + ')';
  }
  function filter() {
    for (const {line,user} of rows) line.hidden = !user.email.toLowerCase().includes(search.value.trim().toLowerCase());
    summarize();
  }
  function add(user) {
    const line = document.createElement('label'), name = document.createElement('span'), select = document.createElement('select');
    name.textContent = user.email + (user.self ? ' (você)' : '') + (!user.active ? ' · Conta inativa ou pendente' : '');
    for (const [value,text] of Object.entries(labels)) {
      const option = new Option(text,value);
      option.disabled = !user.active && value !== 'visitor';
      select.add(option);
    }
    select.value = user.role;
    select.disabled = user.locked;
    select.onchange = summarize;
    line.append(name,select);
    list.append(line);
    rows.push({line,user,select});
  }
  search.oninput = filter;
  el('usersButton').onclick = async () => {
    const id = ++generation;
    list.replaceChildren(); rows = []; search.value = ''; search.disabled = save.disabled = true;
    status.textContent = 'Carregando usuários…';
    dialog.showModal(); document.body.classList.add('settings-open');
    try {
      const accounts = new Map();
      let cursor;
      do {
        const page = await apiFetch('/users' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
        if (generation !== id) return;
        for (const user of page.users) accounts.set(user.id,user);
        cursor = page.cursor;
      } while (cursor);
      [...accounts.values()].sort((a,b) => a.email.localeCompare(b.email)).forEach(add);
      search.disabled = false; filter(); search.focus();
    } catch (err) { if (generation === id) status.textContent = err.message; }
  };
  close.onclick = () => {
    if (busy || (dirty().length && !window.confirm('Sair sem salvar as alterações de acesso?'))) return;
    generation++; dialog.close(); document.body.classList.remove('settings-open');
  };
  dialog.oncancel = e => { e.preventDefault(); close.click(); };
  save.onclick = async () => {
    const changes = dirty();
    if (busy || !changes.length) return;
    const summary = changes.map(({user,select}) => user.email + ' → ' + labels[select.value]).join('\n');
    if (!window.confirm('Confirmar mudanças de acesso?\n' + summary)) return;
    busy = close.disabled = save.disabled = search.disabled = true;
    rows.forEach(r => r.select.disabled = true);
    let done = 0;
    status.textContent = 'Salvando…';
    try {
      for (const {user,select} of changes) {
        await apiFetch('/users',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({id:user.id,role:select.value,previous:user.role})});
        user.role = select.value; done++;
      }
      status.textContent = 'Alterações salvas.';
    } catch (err) { status.textContent = done + ' de ' + changes.length + ' salvas. ' + err.message; }
    finally {
      busy = close.disabled = search.disabled = false;
      rows.forEach(r => r.select.disabled = r.user.locked);
      save.disabled = !dirty().length;
    }
  };
})();
