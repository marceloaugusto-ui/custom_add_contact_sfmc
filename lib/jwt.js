const JWT = require('jwt-simple');

const SECRET = process.env.JWT_SECRET;

/**
 * O Journey Builder envia o payload assinado (application/jwt) quando useJwt = true.
 * Se JWT_SECRET não estiver configurado, cai para JSON puro (útil em dev local).
 */
function decodePayload(req) {
  const isJwt = Buffer.isBuffer(req.body) || typeof req.body === 'string';

  if (!isJwt) return req.body || {};

  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : req.body;
  if (!raw) return {};

  if (!SECRET) {
    // sem verificação de assinatura: apenas decodifica (NÃO usar em produção)
    return JWT.decode(raw, null, true);
  }
  return JWT.decode(raw, SECRET);
}

/**
 * Achata inArguments ([{a:1},{b:2}]) em um único objeto.
 */
function flattenInArguments(payload) {
  const list = payload?.inArguments || payload?.arguments?.execute?.inArguments || [];
  return Object.assign({}, ...list);
}

module.exports = { decodePayload, flattenInArguments };
