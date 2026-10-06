#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');
const QRCode = require('qrcode');

const args = process.argv.slice(2);
const command = args[0] || 'help';

const HOST = process.env.DEPLOY_HOST || 'localhost';
const PORT = process.env.DEPLOY_PORT || 8080;
const BASE_URL = `http://${HOST}:${PORT}`;

console.log(`\n\x1b[36m⚡ InstantShare CLI - Deployment Engine\x1b[0m`);

if (command === 'share') {
  const port = parseInt(args[1] || '3000', 10);
  startTunnel(port);
} else if (command === 'run') {
  const folder = path.resolve(args[1] || '.');
  uploadFolder(folder);
} else if (command === 'status') {
  fetchStatus();
} else {
  console.log(`
Usage:
  instant share <port>       Share a local server port via live URL across any network
  instant run <folder>       Upload and deploy a local folder to get a shareable link
  instant status             List all active running deployments & preview links

Examples:
  node cli/bin/instant.js share 3000
  node cli/bin/instant.js run ./test-project
  node cli/bin/instant.js status
  `);
}

// ------------------------------------------------------------------
// instant share <port>
// ------------------------------------------------------------------
async function startTunnel(port) {
  console.log(`\x1b[33m[1/3] Registering session for localhost:${port}...\x1b[0m`);
  try {
    const res = await postJson(`${BASE_URL}/api/v1/sessions/create`, { targetPort: port });
    console.log(`\x1b[32m[2/3] Live Link Created!\x1b[0m`);
    console.log(`\n\x1b[1m\x1b[32m✨ Generated Link:\x1b[0m \x1b[4m\x1b[36m${res.url}\x1b[0m`);

    // Render terminal QR code
    try {
      const qrAscii = await QRCode.toString(res.url, { type: 'terminal', small: true });
      console.log(`\n\x1b[90mScan with mobile device:\x1b[0m\n${qrAscii}`);
    } catch (_) {}

    console.log(`\x1b[33m[3/3] Establishing resilient tunnel socket...\x1b[0m`);
    const wsUrl = `ws://${HOST}:${PORT}/tunnel?subdomain=${res.subdomain}`;
    connectTunnel(wsUrl, port);
  } catch (err) {
    console.error(`\x1b[31m[-] Tunnel creation failed:\x1b[0m`, err.message);
  }
}

function connectTunnel(wsUrl, localPort) {
  const ws = new WebSocket(wsUrl);

  ws.on('open', () => {
    console.log(`\x1b[32m[✓ Online]\x1b[0m Tunnel connected. Forwarding traffic to http://localhost:${localPort}`);
    console.log(`\x1b[90mListening for requests... (Press Ctrl+C to exit)\x1b[0m\n`);
  });

  ws.on('message', data => {
    const msg = JSON.parse(data.toString());
    const req = http.request({
      hostname: '127.0.0.1',
      port: localPort,
      path: msg.path,
      method: msg.method,
      headers: { ...msg.headers, host: `localhost:${localPort}` }
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        console.log(`\x1b[90m[${new Date().toLocaleTimeString()}]\x1b[0m \x1b[32m${msg.method}\x1b[0m ${msg.path} -> \x1b[33m${res.statusCode}\x1b[0m`);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({
            requestId: msg.requestId,
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('base64')
          }));
        }
      });
    });

    req.on('error', err => {
      console.error(`\x1b[31m[-] Error connecting to local port ${localPort}:\x1b[0m`, err.message);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          requestId: msg.requestId,
          status: 502,
          body: Buffer.from(`Local server on port :${localPort} unreachable`).toString('base64')
        }));
      }
    });

    if (msg.body) req.write(Buffer.from(msg.body, 'base64'));
    req.end();
  });

  ws.on('close', () => {
    console.log(`\x1b[33m[!] Tunnel disconnected. Reconnecting across network in 2s...\x1b[0m`);
    setTimeout(() => connectTunnel(wsUrl, localPort), 2000);
  });
}

// ------------------------------------------------------------------
// instant run <folder>
// ------------------------------------------------------------------
async function uploadFolder(folder) {
  if (!fs.existsSync(folder)) {
    console.error(`\x1b[31m[-] Folder not found:\x1b[0m ${folder}`);
    return;
  }

  console.log(`\x1b[33m[1/3] Scanning folder:\x1b[0m ${folder}`);
  const filesMap = {};
  const IGNORE = ['node_modules', '.git', '.next', 'dist', 'build', '.cache'];

  function scan(dir, base) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORE.includes(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(base, full).replace(/\\/g, '/');
      if (ent.isDirectory()) scan(full, base);
      else if (ent.isFile()) filesMap[rel] = fs.readFileSync(full, 'utf8');
    }
  }

  scan(folder, folder);
  const count = Object.keys(filesMap).length;
  console.log(`\x1b[32m[2/3] Uploading ${count} source files to runner...\x1b[0m`);

  try {
    const res = await postJson(`${BASE_URL}/api/deploy`, { files: filesMap });
    console.log(`\x1b[32m[3/3] Deployment Active!\x1b[0m`);
    console.log(`\n\x1b[1m\x1b[32m✨ Generated Shareable Link:\x1b[0m \x1b[4m\x1b[36m${res.link}\x1b[0m`);

    // Render terminal QR code
    try {
      const qrAscii = await QRCode.toString(res.link, { type: 'terminal', small: true });
      console.log(`\n\x1b[90mMobile preview:\x1b[0m\n${qrAscii}`);
    } catch (_) {}

    console.log(`\x1b[90mStreaming execution logs (Ctrl+C to exit):\x1b[0m`);
    const ws = new WebSocket(`ws://${HOST}:${PORT}/sandbox-logs?id=${res.deploymentId}`);
    ws.on('message', d => {
      const msg = JSON.parse(d.toString());
      if (msg.type === 'log') process.stdout.write(msg.data);
    });
  } catch (err) {
    console.error(`\x1b[31m[-] Upload failed:\x1b[0m`, err.message);
  }
}

// ------------------------------------------------------------------
// instant status
// ------------------------------------------------------------------
function fetchStatus() {
  http.get(`${BASE_URL}/api/deployments`, res => {
    let raw = '';
    res.on('data', c => raw += c);
    res.on('end', () => {
      try {
        const data = JSON.parse(raw);
        console.log(`\nActive Deployments: \x1b[32m${data.count}\x1b[0m\n`);
        if (data.deployments.length === 0) {
          console.log(`No active deployments running currently.`);
        } else {
          data.deployments.forEach((d, idx) => {
            console.log(`[${idx + 1}] ID: ${d.id}`);
            console.log(`    Status: ${d.status}`);
            console.log(`    Port: ${d.port}`);
            console.log(`    Requests: ${d.requestCount}`);
            console.log(`    URL: ${BASE_URL}/s/${d.id}/\n`);
          });
        }
      } catch (e) {
        console.error('Failed to parse status response:', e.message);
      }
    });
  }).on('error', err => {
    console.error('Service offline:', err.message);
  });
}

function postJson(url, payload) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const bodyStr = JSON.stringify(payload);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr)
      }
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(new Error(data));
        }
      });
    });
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });
}
