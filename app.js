require('dotenv').config();

const express = require('express');
const morgan = require('morgan');
const path = require('path');
const fs = require('fs');
const serverless = require('serverless-http'); // <-- NOVA BIBLIOTECA ADICIONADA AQUI

const activityRoutes = require('./routes/activity');
const apiRoutes = require('./routes/api');

const app = express();
const PORT = process.env.PORT || 3000;
const APP_URL = (process.env.APP_URL || `https://pnimi27wnwcovyop7a3hu2xamy0kivbs.lambda-url.us-east-1.on.aws/`).replace(/\/$/, '');

app.use(morgan('tiny'));

// O execute do Journey Builder chega como application/jwt (raw). Precisa vir ANTES do json parser.
app.use(express.raw({ type: 'application/jwt', limit: '2mb' }));
app.use(express.json({ limit: '2mb' }));

// A UI roda dentro de um iframe do Marketing Cloud
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self' https://*.marketingcloudapps.com https://*.exacttarget.com https://*.marketingcloudapis.com");
  res.setHeader('X-Frame-Options', 'ALLOW-FROM https://mc.exacttarget.com');
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// config.json servido dinamicamente com a URL pública da app
app.get(['/config.json', '/config'], (req, res) => {
  const raw = fs.readFileSync(path.join(__dirname, 'config', 'config.json'), 'utf8');
  const parsed = JSON.parse(
    raw
      .replace(/__APP_URL__/g, APP_URL)
      .replace(/__APP_EXT_KEY__/g, process.env.APP_EXTENSION_KEY || 'de-writer-activity')
  );
  res.status(200).json(parsed);
});

app.use('/journeybuilder', activityRoutes);
app.use('/api', apiRoutes);

app.get('/health', (req, res) => res.json({ status: 'up', appUrl: APP_URL }));

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error('[unhandled]', err);
  res.status(500).json({ status: 'error', message: err.message });
});

// app.listen FOI REMOVIDO: A AWS Lambda é quem gerencia a inicialização do servidor agora.

// EXPORTAÇÃO MODIFICADA: Envelopa o seu app Express para funcionar na Lambda
module.exports.handler = serverless(app);