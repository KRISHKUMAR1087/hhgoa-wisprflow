const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const activeDeployments = new Map();

// Strict security forbidden patterns: prevent path traversal and sensitive files
const FORBIDDEN_FILE_PATTERNS = [
  /\.env($|\..*)/i,              // .env, .env.local, .env.production
  /\.git($|\/|\\)/i,             // Git metadata
  /id_rsa/i,                     // SSH keys
  /\.pem$/i,                     // SSL/TLS certs & private keys
  /\.key$/i,
  /\.aws($|\/|\\)/i,             // AWS credentials
  /\.bash_history/i,
  /passwd/i,
  /shadow/i,
  /\.\./                         // Path traversal attempt (../../)
];

// Dangerous extensions that cannot be uploaded
const BLOCKED_EXTENSIONS = [
  '.exe', '.bat', '.cmd', '.vbs', '.ps1', '.sh', '.dll', '.so', '.com', '.scr', '.msi'
];

// Maximum limits for security
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB per file
const MAX_TOTAL_FILES = 500;                  // Max 500 files per upload
const MAX_TOTAL_SIZE = 50 * 1024 * 1024;      // 50 MB total upload size

function sanitizePath(baseDir, relativePath) {
  const cleanRel = path.normalize(relativePath).replace(/^(\.\.[\/\\])+/, '');
  const targetPath = path.resolve(baseDir, cleanRel);
  if (!targetPath.startsWith(path.resolve(baseDir))) {
    throw new Error(`Security Violation: Path traversal detected on "${relativePath}".`);
  }
  return targetPath;
}

function validateFileSecurity(relPath, content) {
  for (const pattern of FORBIDDEN_FILE_PATTERNS) {
    if (pattern.test(relPath)) {
      throw new Error(`Security Violation: Uploading sensitive file "${relPath}" is prohibited.`);
    }
  }

  const ext = path.extname(relPath).toLowerCase();
  if (BLOCKED_EXTENSIONS.includes(ext)) {
    throw new Error(`Security Violation: Executable extension "${ext}" is blocked for security.`);
  }

  const size = Buffer.byteLength(content, 'utf8');
  if (size > MAX_FILE_SIZE_BYTES) {
    throw new Error(`File "${relPath}" exceeds max size of 5MB.`);
  }

  return size;
}

function killProcessTree(pid) {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', pid.toString(), '/f', '/t']);
    } else {
      process.kill(-pid, 'SIGTERM');
    }
  } catch (e) {
    try { process.kill(pid); } catch (_) {}
  }
}

/**
 * Finds the actual project root inside targetDir
 * (Handles single nested parent folder from browser uploads)
 */
function findEffectiveProjectRoot(targetDir) {
  let current = targetDir;
  while (true) {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    // If package.json or index.html exists here, this is the root
    if (entries.some(e => e.name === 'package.json' || e.name === 'index.html')) {
      return current;
    }
    // If there is only 1 entry and it is a directory, descend
    const dirs = entries.filter(e => e.isDirectory());
    if (entries.length === 1 && dirs.length === 1) {
      current = path.join(current, dirs[0].name);
    } else {
      return current;
    }
  }
}

/**
 * Sandboxed runner with strict validation, root auto-detection, and resource caps
 */
async function deployProject(deploymentId, filesMap, options = {}) {
  const fileEntries = Object.entries(filesMap);
  if (fileEntries.length > MAX_TOTAL_FILES) {
    throw new Error(`Upload rejected: Max ${MAX_TOTAL_FILES} files allowed. Received ${fileEntries.length}.`);
  }

  let totalSize = 0;
  for (const [relPath, content] of fileEntries) {
    totalSize += validateFileSecurity(relPath, content);
  }
  if (totalSize > MAX_TOTAL_SIZE) {
    throw new Error(`Upload rejected: Total project size exceeds 50MB limit.`);
  }

  // 1. Create sandbox directory
  const sandboxDir = path.join(os.tmpdir(), 'instantshare-sandbox', deploymentId);
  fs.mkdirSync(sandboxDir, { recursive: true });

  // 2. Write validated files
  for (const [relPath, content] of fileEntries) {
    const fullPath = sanitizePath(sandboxDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, { mode: 0o644 });
  }

  // 3. Auto-detect real project root (unwrapping parent directory if wrapped)
  const projectRoot = findEffectiveProjectRoot(sandboxDir);

  const port = 30000 + Math.floor(Math.random() * 25000);
  const isWindows = process.platform === 'win32';

  const record = {
    id: deploymentId,
    dir: projectRoot,
    sandboxDir: sandboxDir,
    port,
    status: 'initializing',
    process: null,
    logs: [],
    requestCount: 0,
    createdAt: new Date(),
    lastActivity: Date.now(),
    wsClients: new Set()
  };

  activeDeployments.set(deploymentId, record);

  const broadcastLog = (msg, isErr = false) => {
    record.logs.push(msg);
    if (record.logs.length > 1000) record.logs.shift();
    for (const ws of record.wsClients) {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'log', data: msg, isErr }));
      }
    }
  };

  // 4. Parse package.json
  const pkgPath = path.join(projectRoot, 'package.json');
  let pkg = null;
  if (fs.existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch (_) {}
  }

  let runCommand = 'node';
  let runArgs = [];

  if (pkg && pkg.scripts && pkg.scripts.dev) {
    runCommand = isWindows ? 'npm.cmd' : 'npm';
    runArgs = ['run', 'dev'];
  } else if (pkg && pkg.scripts && pkg.scripts.start) {
    runCommand = isWindows ? 'npm.cmd' : 'npm';
    runArgs = ['start'];
  } else if (fs.existsSync(path.join(projectRoot, 'index.html'))) {
    // Pure HTML/CSS/JS SPA runner
    const spaServer = `
      const http = require('http');
      const fs = require('fs');
      const path = require('path');
      const mimeTypes = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.svg': 'image/svg+xml'
      };
      const server = http.createServer((req, res) => {
        let reqPath = req.url.split('?')[0];
        let filePath = path.join(__dirname, reqPath === '/' ? 'index.html' : reqPath);
        if (!filePath.startsWith(__dirname)) {
          res.writeHead(403); return res.end('Access Denied');
        }
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath);
          res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain' });
          fs.createReadStream(filePath).pipe(res);
        } else {
          let fallback = path.join(__dirname, 'index.html');
          if (fs.existsSync(fallback)) {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            fs.createReadStream(fallback).pipe(res);
          } else {
            res.writeHead(404); res.end('Not Found');
          }
        }
      });
      server.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('Static preview online'));
    `;
    fs.writeFileSync(path.join(projectRoot, '_serve.js'), spaServer);
    runArgs = ['_serve.js'];
  } else if (fs.existsSync(path.join(projectRoot, 'server.js'))) {
    runArgs = ['server.js'];
  } else if (fs.existsSync(path.join(projectRoot, 'app.js'))) {
    runArgs = ['app.js'];
  }

  broadcastLog(`[Sandbox] Root: ${projectRoot}\n[Sandbox] Starting: ${runCommand} ${runArgs.join(' ')}\n`);

  const safeEnv = {
    PATH: process.env.PATH,
    PORT: port.toString(),
    NODE_ENV: 'development',
    HOST: '0.0.0.0',
    SYSTEMROOT: process.env.SYSTEMROOT,
    TEMP: os.tmpdir(),
    TMP: os.tmpdir()
  };

  const child = spawn(runCommand, runArgs, {
    cwd: projectRoot,
    env: safeEnv,
    shell: true
  });

  record.process = child;
  record.status = 'running';

  child.stdout.on('data', d => broadcastLog(d.toString()));
  child.stderr.on('data', d => broadcastLog(d.toString(), true));

  child.on('close', code => {
    record.status = 'stopped';
    broadcastLog(`\n[Process terminated with code ${code}]\n`);
  });

  // Cleanup after 1 hour
  setTimeout(() => {
    if (activeDeployments.has(deploymentId)) {
      stopDeployment(deploymentId);
    }
  }, 60 * 60 * 1000);

  return record;
}

function getDeployment(deploymentId) {
  const dep = activeDeployments.get(deploymentId);
  if (dep) dep.lastActivity = Date.now();
  return dep;
}

function stopDeployment(deploymentId) {
  const dep = activeDeployments.get(deploymentId);
  if (dep) {
    if (dep.process) killProcessTree(dep.process.pid);
    dep.status = 'stopped';
    activeDeployments.delete(deploymentId);
    try {
      fs.rmSync(dep.sandboxDir || dep.dir, { recursive: true, force: true });
    } catch (_) {}
    return true;
  }
  return false;
}

function listActiveDeployments() {
  const list = [];
  for (const [id, dep] of activeDeployments.entries()) {
    list.push({
      id,
      status: dep.status,
      port: dep.port,
      createdAt: dep.createdAt,
      requestCount: dep.requestCount,
      lastActivity: new Date(dep.lastActivity)
    });
  }
  return list;
}

module.exports = {
  deployProject,
  getDeployment,
  stopDeployment,
  listActiveDeployments,
  activeDeployments
};
