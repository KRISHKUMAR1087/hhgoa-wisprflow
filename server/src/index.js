const http = require('http');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const crypto = require('crypto');
const unzipper = require('unzipper');

const PORT = process.env.PORT || 8080;
const app = express();
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));

// Active tunnels: subdomain -> { ws, pending: Map<requestId, res>, info }
const activeTunnels = new Map();
// Active sandboxes: id -> { process, dir, port, logs: [], status }
const activeSandboxes = new Map();

// Helper to generate clean IDs
function generateSubdomain() {
  return 'dev-' + crypto.randomBytes(3).toString('hex');
}

// -------------------------------------------------------------
// 1. Web Portal & Static Assets
// -------------------------------------------------------------
app.use('/public', express.static(path.join(__dirname, '../public')));

// Create Session Endpoint (Used by Web UI and CLI)
app.post('/api/v1/sessions/create', (req, res) => {
  const { mode = 'tunnel', targetPort = 3000 } = req.body;
  const subdomain = generateSubdomain();
  const token = 'tok_' + crypto.randomBytes(16).toString('hex');
  const host = req.get('host');
  const protocol = req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';

  // Support both subdomain and path routing (for local dev without wildcard DNS)
  const shareableUrl = `${protocol}://${subdomain}.${host.replace(/^[^:]+/, 'instant.run')}`;
  const directPathUrl = `${protocol}://${host}/s/${subdomain}/`;

  res.json({
    subdomain,
    token,
    url: directPathUrl,
    customDomainUrl: shareableUrl,
    mode,
    targetPort,
    expiresIn: '2h'
  });
});

// Upload and Launch Sandbox Endpoint (Folder drop / CLI up)
app.post('/api/v1/sandbox/upload', async (req, res) => {
  const subdomain = generateSubdomain();
  const token = 'tok_' + crypto.randomBytes(16).toString('hex');
  const tempDir = path.join(os.tmpdir(), 'instantshare-' + subdomain);

  try {
    fs.mkdirSync(tempDir, { recursive: true });

    // Expecting base64 zip or raw files in JSON payload
    if (req.body.files) {
      // Direct file list: { "index.html": "content", "server.js": "..." }
      for (const [relPath, content] of Object.entries(req.body.files)) {
        const fullPath = path.join(tempDir, relPath);
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, content);
      }
    } else if (req.body.zipBase64) {
      const buffer = Buffer.from(req.body.zipBase64, 'base64');
      const directory = await unzipper.Open.buffer(buffer);
      await directory.extract({ path: tempDir });
    } else {
      return res.status(400).json({ error: 'No files or zip payload provided' });
    }

    // Inspect project and determine start command
    let runCommand = 'npm start';
    let runArgs = [];
    let detectedPort = 3000;

    const pkgPath = path.join(tempDir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg.scripts && pkg.scripts.dev) {
          runCommand = 'npm';
          runArgs = ['run', 'dev'];
        } else if (pkg.scripts && pkg.scripts.start) {
          runCommand = 'npm';
          runArgs = ['start'];
        }
      } catch (e) {
        console.error('Error parsing package.json:', e);
      }
    } else if (fs.existsSync(path.join(tempDir, 'index.html'))) {
      // Static site: serve using simple static server
      runCommand = 'node';
      const staticServerScript = `
        const http = require('http');
        const fs = require('fs');
        const path = require('path');
        const server = http.createServer((req, res) => {
          let reqPath = req.url === '/' ? '/index.html' : req.url;
          let file = path.join(__dirname, reqPath);
          if (fs.existsSync(file) && fs.statSync(file).isFile()) {
            let ext = path.extname(file);
            let mime = ext === '.html' ? 'text/html' : ext === '.js' ? 'application/javascript' : ext === '.css' ? 'text/css' : 'text/plain';
            res.writeHead(200, { 'Content-Type': mime });
            fs.createReadStream(file).pipe(res);
          } else {
            res.writeHead(404); res.end('Not found');
          }
        });
        server.listen(process.env.PORT || 3000, () => console.log('Static preview ready'));
      `;
      fs.writeFileSync(path.join(tempDir, '_serve.js'), staticServerScript);
      runArgs = ['_serve.js'];
    }

    // Assign sandbox port
    const sandboxPort = 40000 + Math.floor(Math.random() * 20000);

    // Spawn sandbox process
    const isWindows = process.platform === 'win32';
    const cmd = isWindows && runCommand === 'npm' ? 'npm.cmd' : runCommand;

    const child = spawn(cmd, runArgs, {
      cwd: tempDir,
      env: {
        ...process.env,
        PORT: sandboxPort.toString(),
        NODE_ENV: 'development',
        HOST: '0.0.0.0'
      },
      shell: true
    });

    const sandbox = {
      id: subdomain,
      process: child,
      dir: tempDir,
      port: sandboxPort,
      logs: [],
      status: 'starting'
    };

    activeSandboxes.set(subdomain, sandbox);

    child.stdout.on('data', (d) => {
      const msg = d.toString();
      sandbox.logs.push(msg);
      if (sandbox.logs.length > 500) sandbox.logs.shift();
      if (sandbox.wsClient && sandbox.wsClient.readyState === WebSocket.OPEN) {
        sandbox.wsClient.send(JSON.stringify({ type: 'log', data: msg }));
      }
    });

    child.stderr.on('data', (d) => {
      const msg = d.toString();
      sandbox.logs.push(msg);
      if (sandbox.logs.length > 500) sandbox.logs.shift();
      if (sandbox.wsClient && sandbox.wsClient.readyState === WebSocket.OPEN) {
        sandbox.wsClient.send(JSON.stringify({ type: 'log', data: msg, isError: true }));
      }
    });

    child.on('close', (code) => {
      sandbox.status = 'stopped';
      sandbox.logs.push(`[Process exited with code ${code}]`);
    });

    const host = req.get('host');
    const protocol = req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';

    res.json({
      success: true,
      subdomain,
      token,
      url: `${protocol}://${host}/s/${subdomain}/`,
      port: sandboxPort
    });
  } catch (err) {
    console.error('Sandbox allocation failure:', err);
    res.status(500).json({ error: err.message });
  }
});

// Logs streaming endpoint for sandboxes
app.get('/api/v1/sandbox/:id/logs', (req, res) => {
  const sb = activeSandboxes.get(req.params.id);
  if (!sb) return res.status(404).json({ error: 'Sandbox not found' });
  res.json({ logs: sb.logs, status: sb.status, port: sb.port });
});

// -------------------------------------------------------------
// 2. Main Portal Page (HTML UI)
// -------------------------------------------------------------
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// -------------------------------------------------------------
// 3. Reverse Proxy Route (/s/:subdomain/*)
// -------------------------------------------------------------
app.all('/s/:subdomain*', async (req, res) => {
  const subdomain = req.params.subdomain;
  const targetPath = req.params[0] || '/';

  // Check if routed to an active Tunnel (CLI mode)
  if (activeTunnels.has(subdomain)) {
    return proxyToTunnel(subdomain, targetPath, req, res);
  }

  // Check if routed to an active Sandbox (Cloud runner mode)
  if (activeSandboxes.has(subdomain)) {
    return proxyToSandbox(subdomain, targetPath, req, res);
  }

  res.status(502).send(`
    <html>
      <head><title>502 - Preview Offline</title></head>
      <body style="font-family: system-ui; background: #09090b; color: #f43f5e; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0;">
        <div style="text-align: center; border: 1px solid #27272a; padding: 2.5rem; border-radius: 1rem; background: #18181b;">
          <h1 style="color: #f43f5e; margin: 0 0 0.5rem 0;">Preview Offline (502)</h1>
          <p style="color: #a1a1aa; margin: 0 0 1.5rem 0;">No active dev server or CLI tunnel is connected for <b>${subdomain}</b>.</p>
          <a href="/" style="background: #3b82f6; color: white; padding: 0.6rem 1.2rem; border-radius: 0.5rem; text-decoration: none; font-weight: 500;">Back to Dashboard</a>
        </div>
      </body>
    </html>
  `);
});

// Proxy function for WebSocket-connected CLI tunnels
function proxyToTunnel(subdomain, targetPath, req, res) {
  const tunnel = activeTunnels.get(subdomain);
  if (!tunnel || tunnel.ws.readyState !== WebSocket.OPEN) {
    return res.status(502).send('Tunnel client connection inactive or closed.');
  }

  const requestId = crypto.randomUUID();
  const chunks = [];

  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    const bodyBuffer = Buffer.concat(chunks);
    const msg = {
      requestId,
      method: req.method,
      path: targetPath + (req._parsedUrl.search || ''),
      headers: req.headers,
      body: bodyBuffer.toString('base64')
    };

    // Register pending response
    tunnel.pending.set(requestId, res);

    // Timeout guard: 30 seconds
    const timer = setTimeout(() => {
      if (tunnel.pending.has(requestId)) {
        tunnel.pending.delete(requestId);
        if (!res.headersSent) {
          res.status(504).send('Gateway Timeout: local dev server did not respond.');
        }
      }
    }, 30000);

    res.on('close', () => {
      clearTimeout(timer);
      tunnel.pending.delete(requestId);
    });

    try {
      tunnel.ws.send(JSON.stringify(msg));
    } catch (err) {
      clearTimeout(timer);
      tunnel.pending.delete(requestId);
      res.status(502).send('Failed to transmit frame to tunnel client.');
    }
  });
}

// Proxy function for local sandboxes
function proxyToSandbox(subdomain, targetPath, req, res) {
  const sandbox = activeSandboxes.get(subdomain);
  const targetUrl = `http://127.0.0.1:${sandbox.port}${targetPath}${req._parsedUrl.search || ''}`;

  const proxyReq = http.request(targetUrl, {
    method: req.method,
    headers: { ...req.headers, host: `localhost:${sandbox.port}` }
  }, (proxyRes) => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', (err) => {
    res.status(502).send(`
      <html>
        <body style="background:#09090b; color:white; font-family:sans-serif; padding:2rem;">
          <h2>Sandbox Dev Server Starting or Unreachable</h2>
          <p>${err.message}</p>
          <p>Please wait a moment while the server boots up...</p>
          <script>setTimeout(() => location.reload(), 2000);</script>
        </body>
      </html>
    `);
  });

  req.pipe(proxyReq);
}

// -------------------------------------------------------------
// 4. Ingress Server & WebSocket Multiplexer
// -------------------------------------------------------------
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  const urlParams = new URL(req.url, `http://${req.headers.host}`);
  const pathname = urlParams.pathname;

  if (pathname === '/tunnel') {
    const subdomain = urlParams.searchParams.get('subdomain');
    const token = urlParams.searchParams.get('token');

    if (!subdomain) {
      ws.close(1008, 'Missing subdomain parameter');
      return;
    }

    console.log(`[Tunnel] Client connected for subdomain: ${subdomain}`);

    const tunnelEntry = {
      subdomain,
      token,
      ws,
      pending: new Map()
    };

    activeTunnels.set(subdomain, tunnelEntry);

    ws.on('message', (data) => {
      try {
        const responseData = JSON.parse(data.toString());
        const { requestId, status, headers, body } = responseData;

        if (tunnelEntry.pending.has(requestId)) {
          const res = tunnelEntry.pending.get(requestId);
          tunnelEntry.pending.delete(requestId);

          if (!res.headersSent) {
            // Apply response headers
            if (headers) {
              for (const [k, v] of Object.entries(headers)) {
                // Ignore chunked transfer encoding conflicts
                if (k.toLowerCase() === 'transfer-encoding') continue;
                res.setHeader(k, v);
              }
            }
            res.status(status || 200);

            if (body) {
              const buf = Buffer.from(body, 'base64');
              res.send(buf);
            } else {
              res.end();
            }
          }
        }
      } catch (e) {
        console.error('Error handling tunnel response packet:', e);
      }
    });

    ws.on('close', () => {
      console.log(`[Tunnel] Client disconnected: ${subdomain}`);
      activeTunnels.delete(subdomain);
    });

    ws.on('error', (err) => {
      console.error(`[Tunnel] Socket error for ${subdomain}:`, err.message);
    });
  } else if (pathname === '/sandbox-logs') {
    const id = urlParams.searchParams.get('id');
    const sb = activeSandboxes.get(id);
    if (sb) {
      sb.wsClient = ws;
      // Send historical logs
      sb.logs.forEach(log => {
        ws.send(JSON.stringify({ type: 'log', data: log }));
      });
    }
  }
});

server.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════════════════════════════╗
║                   InstantShare Engine Online                   ║
╠════════════════════════════════════════════════════════════════╣
║  🌐 Web Dashboard:      http://localhost:${PORT}                  ║
║  📡 Ingress Proxy:      http://localhost:${PORT}/s/:id/           ║
║  ⚡ Tunnel Gateway:     ws://localhost:${PORT}/tunnel             ║
╚════════════════════════════════════════════════════════════════╝
  `);
});
