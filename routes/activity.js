const express = require('express');
const { decodePayload, flattenInArguments } = require('../lib/jwt');
const sfmc = require('../lib/sfmc');

const router = express.Router();
const FAIL_ON_ERROR = String(process.env.FAIL_ON_ERROR || 'false') === 'true';

/** Endpoints de ciclo de vida — só precisam responder 200. */
['save', 'validate', 'publish', 'stop'].forEach((hook) => {
  router.post(`/${hook}`, (req, res) => {
    try {
      const payload = decodePayload(req);
      console.log(`[${hook}]`, JSON.stringify(payload?.keyValue || payload?.activityObjectID || ''));
      return res.status(200).json({ status: 'ok' });
    } catch (err) {
      console.error(`[${hook}] erro`, err.message);
      return res.status(200).json({ status: 'ok' });
    }
  });
});

function normalize(value, type) {
  if (value === null || value === undefined) return '';
  let out = String(value);

  // binding não resolvido pelo Journey Builder -> trata como vazio
  if (/^\{\{.*\}\}$/.test(out.trim())) return '';

  switch ((type || '').toLowerCase()) {
    case 'boolean':
      if (['1', 'true', 'yes', 'sim', 'y'].includes(out.toLowerCase())) return 'True';
      if (['0', 'false', 'no', 'nao', 'não', 'n'].includes(out.toLowerCase())) return 'False';
      return out;
    case 'date': {
      if (!out) return '';
      const d = new Date(out);
      return Number.isNaN(d.getTime()) ? out : d.toISOString().slice(0, 19).replace('T', ' ');
    }
    case 'number':
    case 'decimal':
      return out.trim();
    default:
      return out;
  }
}

router.post('/execute', async (req, res) => {
  let args;
  try {
    const payload = decodePayload(req);
    args = flattenInArguments(payload);
  } catch (err) {
    console.error('[execute] JWT inválido:', err.message);
    return res.status(401).json({ status: 'error', message: 'JWT inválido' });
  }

  const {
    dataExtensionKey,
    writeMode = 'add',
    fieldNames = [],
    fieldTypes = [],
    primaryKeys = [],
    mid
  } = args;

  if (!dataExtensionKey) {
    return res.status(200).json({ status: 'error', message: 'Data Extension não configurada' });
  }

  // reconstrói a linha: fieldNames[i] recebe o valor resolvido de v{i}
  const row = {};
  fieldNames.forEach((name, i) => {
    const raw = args[`v${i}`];
    if (raw === undefined) return;
    const value = normalize(raw, fieldTypes[i]);
    if (value === '' && !primaryKeys.includes(name)) return; // não sobrescreve com vazio
    row[name] = value;
  });

  if (!Object.keys(row).length) {
    return res.status(200).json({ status: 'error', message: 'Nenhum campo com valor para gravar' });
  }

  try {
    const result = await sfmc.writeRow({
      customerKey: dataExtensionKey,
      row,
      writeMode,
      primaryKeys,
      mid: mid || undefined
    });
    return res.status(200).json({ status: 'ok', ...result });
  } catch (err) {
    const message = err.response?.data?.message || err.message;
    console.error('[execute] falha ao gravar:', dataExtensionKey, message);
    if (FAIL_ON_ERROR) return res.status(400).json({ status: 'error', message });
    return res.status(200).json({ status: 'error', message });
  }
});

module.exports = router;
