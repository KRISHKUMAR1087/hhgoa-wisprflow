const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const activeDeployments = new Map();

/**
 * Unpacks the project folder, detects npm scripts or static HTML,
 * assigns an internal sandbox port, and boots up the process.
 */
function deployProject(deploymentId, filesMap) {
  const targetDir = path.join(os.tmpdir(), 'instantshare-' + deploymentId);
  fs.mkdirSync(targetDir, { recursive: true });

  // 1. Write uploaded files
  for (const [relPath, content] of Object.entries(filesMap)) {
    const fullPath = path.join(targetDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content);
  }

  // 2. Detect project structure
  let runCommand = 'node';
  let runArgs = [];
  const pkgPath = path.join(targetDir, 'package.json');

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
      console.error('Error parsing project package.json:', e);
    }
  }

  // Fallback for static sites (pure HTML/CSS/JS)
  if (runArgs.length === 0 && fs.existsSync(path.join(targetDir, 'index.html'))) {
    const staticServer = `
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
    fs.writeFileSync(path.join(targetDir, '_serve.js'), staticServer);
    runArgs = ['_serve.js'];
  }

  const port = 30000 + Math.floor(Math.random() * 20000);
  const isWindows = process.platform === 'win32';
  const execCmd = isWindows && runCommand === 'npm' ? 'npm.cmd' : runCommand;

  const child = spawn(execCmd, runArgs, {
    cwd: targetDir,
    env: {
      ...process.env,
      PORT: port.toString(),
      NODE_ENV: 'development',
      HOST: '0.0.0.0'
    },
    shell: true
  });

  const record = {
    id: deploymentId,
    dir: targetDir,
    port,
    process: child,
    logs: [],
    createdAt: new Date()
  };

  child.stdout.on('data', d => {
    const text = d.toString();
    record.logs.push(text);
    if (record.ws && record.ws.readyState === 1) {
      record.ws.send(JSON.stringify({ type: 'log', data: text }));
    }
  });

  child.stderr.on('data', d => {
    const text = d.toString();
    record.logs.push(text);
    if (record.ws && record.ws.readyState === 1) {
      record.ws.send(JSON.stringify({ type: 'log', data: text }));
    }
  });

  activeDeployments.set(deploymentId, record);
  return record;
}

function getDeployment(deploymentId) {
  return activeDeployments.get(deploymentId);
}

module.exports = { deployProject, getDeployment, activeDeployments };
