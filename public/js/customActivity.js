'use strict';

var connection = new Postmonger.Session();
var payload = {};
var currentStep = 'step1';

var state = {
  dataExtensions: [],
  filtered: [],
  selectedDE: null,      // { name, key }
  fields: [],            // campos da DE selecionada
  writeMode: 'add',
  mapping: {},           // { nomeDoCampo: "{{Event.xxx.Email}}" }
  schema: []             // [{ key, name, type }]
};

var el = {
  search: document.getElementById('de-search'),
  select: document.getElementById('de-select'),
  status: document.getElementById('de-status'),
  step1: document.getElementById('step1'),
  step2: document.getElementById('step2'),
  body: document.getElementById('mapping-body'),
  subtitle: document.getElementById('mapping-subtitle'),
  error: document.getElementById('mapping-error'),
  upsertWrapper: document.getElementById('mode-upsert-wrapper'),
  upsertWarning: document.getElementById('upsert-warning')
};

/* ------------------------------------------------------------------ *
 * Postmonger
 * ------------------------------------------------------------------ */
connection.on('initActivity', initialize);
connection.on('requestedSchema', onRequestedSchema);
connection.on('clickedNext', onClickedNext);
connection.on('clickedBack', onClickedBack);
connection.on('gotoStep', onGotoStep);

document.addEventListener('DOMContentLoaded', function () {
  connection.trigger('ready');
  connection.trigger('requestSchema');
  bindUI();
  loadDataExtensions();
});

function initialize(data) {
  if (data) payload = data;

  var inArgs = [];
  try {
    inArgs = payload.arguments.execute.inArguments || [];
  } catch (e) { /* primeira configuração */ }

  var args = {};
  inArgs.forEach(function (item) { Object.assign(args, item); });

  if (args.dataExtensionKey) {
    state.selectedDE = { key: args.dataExtensionKey, name: args.dataExtensionName || args.dataExtensionKey };
    state.writeMode = args.writeMode || 'add';

    (args.fieldNames || []).forEach(function (name, i) {
      if (args['v' + i] !== undefined) state.mapping[name] = args['v' + i];
    });

    var radio = document.querySelector('input[name="writeMode"][value="' + state.writeMode + '"]');
    if (radio) radio.checked = true;
  }

  showStep('step1');
}

function onRequestedSchema(data) {
  var schema = (data && data.schema) || [];
  state.schema = schema.map(function (item) {
    var parts = String(item.key).split('.');
    return {
      key: item.key,
      value: '{{' + item.key + '}}',
      name: parts[parts.length - 1],
      group: parts[0],
      type: item.type
    };
  });
  if (currentStep === 'step2') renderMapping();
}

function onClickedNext() {
  if (currentStep === 'step1') {
    if (!state.selectedDE) {
      connection.trigger('updateButton', { button: 'next', enabled: false });
      return;
    }
    loadFields().then(function () { showStep('step2'); });
    return;
  }
  save();
}

function onClickedBack() {
  connection.trigger('prevStep');
}

function onGotoStep(step) {
  showStep(step.key);
  connection.trigger('updateButton', { button: 'back', visible: step.key !== 'step1' });
}

function showStep(key) {
  currentStep = key;
  el.step1.hidden = key !== 'step1';
  el.step2.hidden = key !== 'step2';

  connection.trigger('updateButton', { button: 'back', visible: key !== 'step1' });

  if (key === 'step1') {
    connection.trigger('updateButton', { button: 'next', text: 'próximo', enabled: !!state.selectedDE });
  } else {
    connection.trigger('updateButton', { button: 'next', text: 'concluído', enabled: isMappingValid() });
  }
}

/* ------------------------------------------------------------------ *
 * Passo 1 — Data Extensions
 * ------------------------------------------------------------------ */
function loadDataExtensions() {
  fetch('api/dataextensions')
    .then(function (r) { return r.json(); })
    .then(function (data) {
      state.dataExtensions = data.items || [];
      el.status.textContent = state.dataExtensions.length + ' Data Extensions disponíveis.';
      el.status.classList.remove('error');
      applyFilter('');
    })
    .catch(function (err) {
      el.status.textContent = 'Não foi possível carregar as Data Extensions: ' + err.message;
      el.status.classList.add('error');
    });
}

function applyFilter(term) {
  var q = term.trim().toLowerCase();
  state.filtered = q
    ? state.dataExtensions.filter(function (de) {
        return String(de.name).toLowerCase().indexOf(q) > -1 || String(de.key).toLowerCase().indexOf(q) > -1;
      })
    : state.dataExtensions;

  el.select.innerHTML = '';
  state.filtered.slice(0, 500).forEach(function (de) {
    var opt = document.createElement('option');
    opt.value = de.key;
    opt.textContent = de.name;
    opt.title = 'External Key: ' + de.key;
    if (state.selectedDE && state.selectedDE.key === de.key) opt.selected = true;
    el.select.appendChild(opt);
  });
}

function bindUI() {
  el.search.addEventListener('input', function (e) { applyFilter(e.target.value); });

  el.select.addEventListener('change', function (e) {
    var de = state.dataExtensions.filter(function (d) { return d.key === e.target.value; })[0];
    if (!de) return;
    if (!state.selectedDE || state.selectedDE.key !== de.key) state.mapping = {};
    state.selectedDE = de;
    connection.trigger('updateButton', { button: 'next', enabled: true });
  });

  Array.prototype.forEach.call(document.querySelectorAll('input[name="writeMode"]'), function (input) {
    input.addEventListener('change', function (e) { state.writeMode = e.target.value; });
  });

  document.getElementById('btn-automap').addEventListener('click', function () {
    autoMap(true);
    renderMapping();
  });

  document.getElementById('btn-clear').addEventListener('click', function () {
    state.mapping = {};
    renderMapping();
  });
}

/* ------------------------------------------------------------------ *
 * Passo 2 — Mapeamento
 * ------------------------------------------------------------------ */
function loadFields() {
  el.body.innerHTML = '<tr><td colspan="3">Carregando campos…</td></tr>';
  return fetch('api/dataextensions/' + encodeURIComponent(state.selectedDE.key) + '/fields')
    .then(function (r) { return r.json(); })
    .then(function (data) {
      state.fields = data.fields || [];
      applyUpsertAvailability();
      if (!Object.keys(state.mapping).length) autoMap(false);
      renderMapping();
    })
    .catch(function (err) {
      el.body.innerHTML = '<tr><td colspan="3">Erro ao carregar campos: ' + err.message + '</td></tr>';
    });
}

function hasPrimaryKey() {
  return state.fields.some(function (f) { return f.isPrimaryKey; });
}

function applyUpsertAvailability() {
  var upsertInput = el.upsertWrapper.querySelector('input');
  var allowed = hasPrimaryKey();

  upsertInput.disabled = !allowed;
  el.upsertWrapper.classList.toggle('disabled', !allowed);
  el.upsertWarning.hidden = allowed;

  if (!allowed && state.writeMode === 'addupdate') {
    state.writeMode = 'add';
    document.querySelector('input[name="writeMode"][value="add"]').checked = true;
  }
}

function autoMap(overwrite) {
  state.fields.forEach(function (field) {
    if (!overwrite && state.mapping[field.name]) return;
    var match = state.schema.filter(function (s) {
      return s.name.toLowerCase() === field.name.toLowerCase();
    })[0];
    if (match) state.mapping[field.name] = match.value;
  });
}

function renderMapping() {
  el.subtitle.textContent = 'Data Extension: ' + state.selectedDE.name +
    ' — modo ' + (state.writeMode === 'addupdate' ? 'Add and Update' : 'Add') + '.';

  el.body.innerHTML = '';

  state.fields.forEach(function (field) {
    var tr = document.createElement('tr');

    var tdName = document.createElement('td');
    tdName.innerHTML = escapeHtml(field.name) +
      (field.isPrimaryKey ? '<span class="badge badge-pk">PK</span>' : '') +
      (field.isRequired && !field.isPrimaryKey ? '<span class="badge badge-req">obrigatório</span>' : '');
    tr.appendChild(tdName);

    var tdType = document.createElement('td');
    tdType.textContent = field.type + (field.maxLength ? '(' + field.maxLength + ')' : '');
    tr.appendChild(tdType);

    var tdSource = document.createElement('td');
    tdSource.className = 'source-cell';
    tdSource.appendChild(buildSourceControl(field));
    tr.appendChild(tdSource);

    el.body.appendChild(tr);
  });

  validate();
}

function buildSourceControl(field) {
  var wrapper = document.createElement('div');
  wrapper.className = 'source-cell';

  var select = document.createElement('select');
  var current = state.mapping[field.name] || '';

  select.appendChild(new Option('— não gravar —', ''));

  var groups = {};
  state.schema.forEach(function (item) {
    (groups[item.group] = groups[item.group] || []).push(item);
  });

  Object.keys(groups).forEach(function (groupName) {
    var og = document.createElement('optgroup');
    og.label = groupName === 'Event' ? 'Dados de entrada da jornada' : groupName;
    groups[groupName].forEach(function (item) {
      var opt = new Option(item.name + '  ·  ' + item.key, item.value);
      og.appendChild(opt);
    });
    select.appendChild(og);
  });

  var ogSys = document.createElement('optgroup');
  ogSys.label = 'Contato e sistema';
  [
    ['Contact Key', '{{Contact.Key}}'],
    ['Nome da jornada', '{{Context.Journey.Name}}'],
    ['Versão da jornada', '{{Context.Journey.Version}}'],
    ['Data/hora de execução', '{{SYSTEM.SYSTEM_DATE}}']
  ].forEach(function (pair) { ogSys.appendChild(new Option(pair[0], pair[1])); });
  select.appendChild(ogSys);

  select.appendChild(new Option('Valor fixo ou expressão…', '__custom__'));

  var isKnown = Array.prototype.some.call(select.options, function (o) { return o.value === current; });
  select.value = current && isKnown ? current : (current ? '__custom__' : '');

  var custom = document.createElement('input');
  custom.type = 'text';
  custom.placeholder = 'Ex.: Ativo ou {{Event.DEAudience-xxx.Campo}}';
  custom.value = current && !isKnown ? current : '';
  custom.hidden = select.value !== '__custom__';

  select.addEventListener('change', function () {
    if (select.value === '__custom__') {
      custom.hidden = false;
      state.mapping[field.name] = custom.value;
      custom.focus();
    } else {
      custom.hidden = true;
      if (select.value) state.mapping[field.name] = select.value;
      else delete state.mapping[field.name];
    }
    validate();
  });

  custom.addEventListener('input', function () {
    state.mapping[field.name] = custom.value;
    validate();
  });

  wrapper.appendChild(select);
  wrapper.appendChild(custom);
  return wrapper;
}

function missingFields() {
  return state.fields
    .filter(function (f) {
      return (f.isPrimaryKey || f.isRequired) && !String(state.mapping[f.name] || '').trim();
    })
    .map(function (f) { return f.name; });
}

function isMappingValid() {
  var mapped = Object.keys(state.mapping).filter(function (k) {
    return String(state.mapping[k] || '').trim();
  });
  return mapped.length > 0 && missingFields().length === 0;
}

function validate() {
  var missing = missingFields();
  if (missing.length) {
    el.error.hidden = false;
    el.error.textContent = 'Mapeie os campos obrigatórios / chave primária: ' + missing.join(', ');
  } else {
    el.error.hidden = true;
  }
  connection.trigger('updateButton', { button: 'next', enabled: isMappingValid() });
}

/* ------------------------------------------------------------------ *
 * Salvar
 * ------------------------------------------------------------------ */
function save() {
  var fieldNames = [];
  var fieldTypes = [];
  var values = [];

  state.fields.forEach(function (field) {
    var value = String(state.mapping[field.name] || '').trim();
    if (!value) return;
    fieldNames.push(field.name);
    fieldTypes.push(field.type);
    values.push(value);
  });

  var primaryKeys = state.fields
    .filter(function (f) { return f.isPrimaryKey; })
    .map(function (f) { return f.name; });

  // Bindings ({{...}}) precisam estar em pares chave/valor de primeiro nível
  // para o Journey Builder resolver em runtime.
  var inArguments = [
    { dataExtensionKey: state.selectedDE.key },
    { dataExtensionName: state.selectedDE.name },
    { writeMode: state.writeMode },
    { fieldNames: fieldNames },
    { fieldTypes: fieldTypes },
    { primaryKeys: primaryKeys },
    { contactKey: '{{Contact.Key}}' }
  ];

  values.forEach(function (value, i) {
    var arg = {};
    arg['v' + i] = value;
    inArguments.push(arg);
  });

  payload.arguments = payload.arguments || {};
  payload.arguments.execute = payload.arguments.execute || {};
  payload.arguments.execute.inArguments = inArguments;

  payload.metaData = payload.metaData || {};
  payload.metaData.isConfigured = true;

  payload.name = 'Gravar em ' + state.selectedDE.name;

  connection.trigger('updateActivity', payload);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
