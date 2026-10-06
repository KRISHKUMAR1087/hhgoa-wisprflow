// Frontend Application Logic
const tabWeb = document.getElementById('tab-web');
const tabCli = document.getElementById('tab-cli');
const panelWeb = document.getElementById('panel-web');
const panelCli = document.getElementById('panel-cli');

const dropArea = document.getElementById('drop-area');
const folderInput = document.getElementById('folder-input');
const browseBtn = document.getElementById('browse-btn');
const statusMsg = document.getElementById('status-msg');

const linkCard = document.getElementById('link-card');
const depIdEl = document.getElementById('dep-id');
const generatedUrlInput = document.getElementById('generated-url');
const copyBtn = document.getElementById('copy-btn');
const openLinkBtn = document.getElementById('open-link');
const terminalOutput = document.getElementById('terminal-output');

// Tab Switching
tabWeb.addEventListener('click', () => {
  tabWeb.classList.add('active');
  tabCli.classList.remove('active');
  panelWeb.classList.remove('hidden');
  panelCli.classList.add('hidden');
});

tabCli.addEventListener('click', () => {
  tabCli.classList.add('active');
  tabWeb.classList.remove('active');
  panelCli.classList.remove('hidden');
  panelWeb.classList.add('hidden');
});

// Dropzone interactions
browseBtn.addEventListener('click', () => folderInput.click());

['dragenter', 'dragover'].forEach(eventName => {
  dropArea.addEventListener(eventName, (e) => {
    e.preventDefault();
    dropArea.classList.add('dragover');
  });
});

['dragleave', 'drop'].forEach(eventName => {
  dropArea.addEventListener(eventName, (e) => {
    e.preventDefault();
    dropArea.classList.remove('dragover');
  });
});

dropArea.addEventListener('drop', async (e) => {
  const items = e.dataTransfer.items;
  if (!items) return;

  const filesMap = {};
  statusMsg.textContent = 'Scanning dropped folder...';

  for (let i = 0; i < items.length; i++) {
    const entry = items[i].webkitGetAsEntry();
    if (entry) await scanDirectory(entry, '', filesMap);
  }

  await deployFiles(filesMap);
});

folderInput.addEventListener('change', async (e) => {
  const files = e.target.files;
  if (!files || files.length === 0) return;

  const filesMap = {};
  statusMsg.textContent = `Reading ${files.length} files...`;

  const IGNORE = ['node_modules', '.git', '.next', 'dist', 'build', '.cache'];
  for (const file of files) {
    const relPath = file.webkitRelativePath;
    if (IGNORE.some(ig => relPath.split('/').includes(ig))) continue;
    filesMap[relPath] = await file.text();
  }

  await deployFiles(filesMap);
});

async function scanDirectory(entry, currentPath, filesMap) {
  const IGNORE = ['node_modules', '.git', '.next', 'dist', 'build', '.cache'];
  const fullPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;

  if (IGNORE.some(ig => fullPath.split('/').includes(ig))) return;

  if (entry.isFile) {
    const file = await new Promise(res => entry.file(res));
    filesMap[fullPath] = await file.text();
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    const entries = await new Promise(res => reader.readEntries(res));
    for (const child of entries) {
      await scanDirectory(child, fullPath, filesMap);
    }
  }
}

async function deployFiles(filesMap) {
  const count = Object.keys(filesMap).length;
  if (count === 0) {
    statusMsg.textContent = 'No deployable files found (all ignored or empty).';
    return;
  }

  statusMsg.textContent = `Deploying ${count} source files to sandbox runner...`;
  linkCard.classList.remove('hidden');
  terminalOutput.textContent = `[1/3] Uploading ${count} files...\n`;

  try {
    const res = await fetch('/api/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: filesMap })
    });

    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Deployment failed');

    depIdEl.textContent = `ID: ${data.deploymentId}`;
    generatedUrlInput.value = data.link;
    openLinkBtn.href = data.link;

    statusMsg.textContent = 'Deployment live and accessible worldwide!';
    terminalOutput.textContent += `[2/3] Project deployed on port :${data.port}\n`;
    terminalOutput.textContent += `[3/3] Live Link Ready: ${data.link}\n\n`;

    // Connect to WebSocket logs
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/sandbox-logs?id=${data.deploymentId}`);
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === 'log') {
        terminalOutput.textContent += msg.data;
        terminalOutput.scrollTop = terminalOutput.scrollHeight;
      }
    };
  } catch (err) {
    statusMsg.textContent = 'Error: ' + err.message;
    terminalOutput.textContent += `\n[Deploy Error] ${err.message}`;
  }
}

// Copy actions
copyBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(generatedUrlInput.value);
  copyBtn.textContent = 'Copied!';
  setTimeout(() => copyBtn.textContent = 'Copy Link', 2000);
});

document.querySelectorAll('.cli-copy-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const text = btn.getAttribute('data-copy');
    navigator.clipboard.writeText(text);
    btn.textContent = 'Copied!';
    setTimeout(() => btn.textContent = 'Copy', 2000);
  });
});
