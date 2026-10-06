const http = require('http');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const path = require('path');
const crypto = require('crypto');
const deployRouter = require('./routes/deploy');
const { getDeployment } = require('./services/runner');

const app = express();
const PORT = process.env.PORT || 8080;

app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));

// Static frontend delivery
app.use(express.static(path.join(__dirname, '../../frontend/public')));
app.use(express.static(path.join(__dirname, '../../frontend/src')));

// Active CLI tunnels: subdomain -> { ws, pending: Map }
const activeTunnels = new Map();

// Tunnel Session API (for CLI tunnel mode)
app.post('/api/v1/sessions/create', (req, res) => {
  const { targetPort = 3000 } = req.body;
  const subdomain = 'dev-' + crypto.randomBytes(3).toString('hex');
  const token = 'tok_' + crypto.randomBytes(16).toString('hex');
  const host = req.get('host');
  const protocol = req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';

  res.json({
    subdomain,
    token,
    url: `${protocol}://${host}/s/${subdomain}/`,
    targetPort,
    expiresIn: '2h'
  });
});

// Deploy endpoint
app.use('/api', deployRouter);

// Reverse Proxy for Deployed Links (/s/:id/*)
app.all('/s/:id*', (req, res) => {
  const id = req.params.id;
  const targetPath = req.params[0] || '/';

  // 1. Check if routed to an active CLI tunnel
  if (activeTunnels.has(id)) {
    const tunnel = activeTunnels.get(id);
    if (!tunnel || tunnel.ws.readyState !== WebSocket.OPEN) {
      return res.status(502).send('Tunnel client disconnected.');
    }

    const requestId = crypto.randomUUID();
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      tunnel.pending.set(requestId, res);
      tunnel.ws.send(JSON.stringify({
        requestId,
        method: req.method,
        path: targetPath + (req._parsedUrl.search || ''),
        headers: req.headers,
        body: Buffer.concat(chunks).toString('base64')
      }));
    });
    return;
  }

  // 2. Check if routed to an active sandbox runner
  const deployment = getDeployment(id);
  if (deployment) {
    const targetUrl = `http://127.0.0.1:${deployment.port}${targetPath}${req._parsedUrl.search || ''}`;
    const proxyReq = http.request(targetUrl, {
      method: req.method,
      headers: { ...req.headers, host: `localhost:${deployment.port}` }
    }, (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    });

    proxyReq.on('error', (err) => {
      res.status(502).send(`Sandbox server initializing... please refresh in a moment (${err.message}).`);
    });

    req.pipe(proxyReq);
    return;
  }

  res.status(404).send(`<h2>Deployment not found or session expired</h2>`);
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;

  if (pathname === '/tunnel') {
    const subdomain = url.searchParams.get('subdomain');
    if (!subdomain) return ws.close(1008);

    const tunnelEntry = { subdomain, ws, pending: new Map() };
    activeTunnels.set(subdomain, tunnelEntry);

    ws.on('message', data => {
      try {
        const { requestId, status, headers, body } = JSON.parse(data.toString());
        const res = tunnelEntry.pending.get(requestId);
        if (res && !res.headersSent) {
          tunnelEntry.pending.delete(requestId);
          if (headers) {
            for (const [k, v] of Object.entries(headers)) {
              if (k.toLowerCase() === 'transfer-encoding') continue;
              res.setHeader(k, v);
            }
          }
          res.status(status || 200);
          if (body) res.send(Buffer.from(body, 'base64'));
          else res.end();
        }
      } catch (e) {
        console.error('Frame error:', e);
      }
    });

    ws.on('close', () => activeTunnels.delete(subdomain));
  } else if (pathname === '/sandbox-logs') {
    const id = url.searchParams.get('id');
    const dep = getDeployment(id);
    if (dep) {
      dep.ws = ws;
      dep.logs.forEach(log => ws.send(JSON.stringify({ type: 'log', data: log })));
    }
  }
});

server.listen(PORT, () => {
  console.log(`\n⚡ InstantShare Deployment Service running on http://localhost:${PORT}`);
});
