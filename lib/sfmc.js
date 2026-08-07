const axios = require('axios');
const { XMLParser } = require('fast-xml-parser');

const SUBDOMAIN = process.env.SFMC_SUBDOMAIN;
const CLIENT_ID = process.env.SFMC_CLIENT_ID;
const CLIENT_SECRET = process.env.SFMC_CLIENT_SECRET;
const DEFAULT_MID = process.env.SFMC_MID || null;

const AUTH_URL = `https://${SUBDOMAIN}.auth.marketingcloudapis.com/v2/token`;
const REST_URL = `https://${SUBDOMAIN}.rest.marketingcloudapis.com`;
const SOAP_URL = `https://${SUBDOMAIN}.soap.marketingcloudapis.com/Service.asmx`;

const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false });

const tokenCache = new Map(); // mid -> { token, expiresAt }

async function getToken(mid = DEFAULT_MID) {
  const key = mid || 'default';
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt > Date.now() + 60000) return cached.token;

  const body = {
    grant_type: 'client_credentials',
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET
  };
  if (mid) body.account_id = String(mid);

  const { data } = await axios.post(AUTH_URL, body, { timeout: 15000 });
  tokenCache.set(key, {
    token: data.access_token,
    expiresAt: Date.now() + data.expires_in * 1000
  });
  return data.access_token;
}

function xmlEscape(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function soapCall(action, innerBody, mid) {
  const token = await getToken(mid);
  const envelope = `<?xml version="1.0" encoding="UTF-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:u="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">
  <s:Header>
    <a:Action s:mustUnderstand="1">${action}</a:Action>
    <a:To s:mustUnderstand="1">${SOAP_URL}</a:To>
    <fueloauth xmlns="http://exacttarget.com">${token}</fueloauth>
  </s:Header>
  <s:Body xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
    ${innerBody}
  </s:Body>
</s:Envelope>`;

  const { data } = await axios.post(SOAP_URL, envelope, {
    headers: { 'Content-Type': 'text/xml', SOAPAction: action },
    timeout: 30000
  });
  return parser.parse(data);
}

function toArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Retrieve genérico com paginação (ContinueRequest).
 */
async function retrieve(objectType, properties, filterXml, mid) {
  const results = [];
  let continueRequest = null;
  let guard = 0;

  do {
    const props = properties.map((p) => `<Properties>${p}</Properties>`).join('');
    const inner = `<RetrieveRequestMsg xmlns="http://exacttarget.com/wsdl/partnerAPI">
      <RetrieveRequest>
        ${continueRequest ? `<ContinueRequest>${continueRequest}</ContinueRequest>` : ''}
        <ObjectType>${objectType}</ObjectType>
        ${props}
        ${!continueRequest && filterXml ? filterXml : ''}
      </RetrieveRequest>
    </RetrieveRequestMsg>`;

    const parsed = await soapCall('Retrieve', inner, mid);
    const msg = parsed?.Envelope?.Body?.RetrieveResponseMsg;
    if (!msg) throw new Error('Resposta SOAP inválida no Retrieve de ' + objectType);

    const status = msg.OverallStatus;
    if (status && !['OK', 'MoreDataAvailable'].includes(status)) {
      throw new Error(`Retrieve ${objectType} falhou: ${status} - ${msg.RequestID || ''}`);
    }

    results.push(...toArray(msg.Results));
    continueRequest = status === 'MoreDataAvailable' ? msg.RequestID : null;
    guard += 1;
  } while (continueRequest && guard < 40);

  return results;
}

async function listDataExtensions(mid) {
  const rows = await retrieve(
    'DataExtension',
    ['Name', 'CustomerKey', 'CategoryID', 'IsSendable'],
    null,
    mid
  );
  return rows
    .map((r) => ({
      name: r.Name,
      key: r.CustomerKey,
      categoryId: r.CategoryID,
      isSendable: String(r.IsSendable) === 'true'
    }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

async function getDataExtensionFields(customerKey, mid) {
  const filterXml = `<Filter xsi:type="SimpleFilterPart">
      <Property>DataExtension.CustomerKey</Property>
      <SimpleOperator>equals</SimpleOperator>
      <Value>${xmlEscape(customerKey)}</Value>
    </Filter>`;

  const rows = await retrieve(
    'DataExtensionField',
    ['Name', 'FieldType', 'MaxLength', 'IsRequired', 'IsPrimaryKey', 'Ordinal', 'DefaultValue'],
    filterXml,
    mid
  );

  return rows
    .map((r) => ({
      name: r.Name,
      type: r.FieldType,
      maxLength: r.MaxLength ? Number(r.MaxLength) : null,
      isRequired: String(r.IsRequired) === 'true',
      isPrimaryKey: String(r.IsPrimaryKey) === 'true',
      ordinal: Number(r.Ordinal || 0)
    }))
    .sort((a, b) => a.ordinal - b.ordinal);
}

/**
 * Modo "Add": SOAP Create — insere linha nova. Falha se a PK já existir.
 */
async function insertRow(customerKey, row, mid) {
  const props = Object.keys(row)
    .map((name) => `<Property><Name>${xmlEscape(name)}</Name><Value>${xmlEscape(row[name])}</Value></Property>`)
    .join('');

  const inner = `<CreateRequest xmlns="http://exacttarget.com/wsdl/partnerAPI">
    <Options/>
    <Objects xsi:type="DataExtensionObject">
      <CustomerKey>${xmlEscape(customerKey)}</CustomerKey>
      <Properties>${props}</Properties>
    </Objects>
  </CreateRequest>`;

  const parsed = await soapCall('Create', inner, mid);
  const response = parsed?.Envelope?.Body?.CreateResponse;
  const status = response?.OverallStatus;
  const result = toArray(response?.Results)[0];

  if (status !== 'OK') {
    const message = result?.StatusMessage || status || 'Erro desconhecido no Create';
    const error = new Error(message);
    error.code = result?.ErrorCode;
    throw error;
  }
  return { mode: 'add', status: 'OK' };
}

/**
 * Modo "Add and Update": REST rowset (upsert por chave primária).
 */
async function upsertRow(customerKey, row, primaryKeys, mid) {
  const keys = {};
  const values = {};

  Object.keys(row).forEach((field) => {
    if (primaryKeys.some((pk) => pk.toLowerCase() === field.toLowerCase())) keys[field] = row[field];
    else values[field] = row[field];
  });

  if (!Object.keys(keys).length) {
    throw new Error('Nenhuma chave primária mapeada — upsert impossível nesta Data Extension.');
  }

  const token = await getToken(mid);
  const url = `${REST_URL}/hub/v1/dataevents/key:${encodeURIComponent(customerKey)}/rowset`;
  const { data } = await axios.post(url, [{ keys, values }], {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    timeout: 20000
  });
  return { mode: 'addupdate', status: 'OK', response: data };
}

async function writeRow({ customerKey, row, writeMode, primaryKeys = [], mid }) {
  if (writeMode === 'addupdate') return upsertRow(customerKey, row, primaryKeys, mid);
  return insertRow(customerKey, row, mid);
}

module.exports = {
  getToken,
  listDataExtensions,
  getDataExtensionFields,
  writeRow,
  insertRow,
  upsertRow
};
