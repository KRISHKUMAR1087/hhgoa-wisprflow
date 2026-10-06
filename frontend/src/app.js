// Clean, Secure Frontend Application Engine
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
const qrContainer = document.getElementById('qr-container');
const qrImg = document.getElementById('qr-img');

// Tab Navigation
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

// Drag and Drop
browseBtn.addEventListener('click', () => folderInput.click());

['dragenter', 'dragover'].forEach(name => {
  dropArea.addEventListener(name, (e) => {
    e.preventDefault();
    dropArea.classList.add('dragover');
  });
});

['dragleave', 'drop'].forEach(name => {
  dropArea.addEventListener(name, (e) => {
    e.preventDefault();
    dropArea.classList.remove('dragover');
  });
});

// Strict client-side security filtering before anything leaves the browser
const FORBIDDEN_FILENAMES = ['.env', '.git', 'id_rsa', '.pem', '.key', 'node_modules', '.next', 'dist', 'build', '.cache'];

function isFileSafe(path) {
  const parts = path.toLowerCase().split(/[/\\]/);
  for (const part of parts) {
    if (FORBIDDEN_FILENAMES.some(forbidden => part.startsWith(forbidden) || part === forbidden)) {
      return false;
    }
  }
  return true;
}

// Clipboard Paste
window.addEventListener('paste', async (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;

  const filesMap = {};
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === 'file') {
      const file = item.getAsFile();
      if (file && isFileSafe(file.name)) {
        filesMap[file.name] = await file.text();
      }
    }
  }

  if (Object.keys(filesMap).length > 0) {
    statusMsg.textContent = 'Detected files from clipboard. Scanning security...';
    await uploadProject(filesMap);
  }
});

// Folder Input Change
folderInput.addEventListener('change', async (e) => {
  const files = e.target.files;
  if (!files || files.length === 0) return;

  const filesMap = {};
  statusMsg.textContent = `Scanning ${files.length} files...`;

  for (const file of files) {
    const relPath = file.webkitRelativePath || file.name;
    if (!isFileSafe(relPath)) continue;
    filesMap[relPath] = await file.text();
  }

  await uploadProject(filesMap);
});

// Folder Drag & Drop
dropArea.addEventListener('drop', async (e) => {
  const items = e.dataTransfer.items;
  if (!items) return;

  const filesMap = {};
  statusMsg.textContent = 'Scanning dropped folder...';

  for (let i = 0; i < items.length; i++) {
    const entry = items[i].webkitGetAsEntry();
    if (entry) await scanDirectoryTree(entry, '', filesMap);
  }

  await uploadProject(filesMap);
});

async function scanDirectoryTree(entry, currentPath, filesMap) {
  const fullPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
  if (!isFileSafe(fullPath)) return;

  if (entry.isFile) {
    const file = await new Promise(res => entry.file(res));
    filesMap[fullPath] = await file.text();
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    const entries = await new Promise(res => reader.readEntries(res));
    for (const child of entries) {
      await scanDirectoryTree(child, fullPath, filesMap);
    }
  }
}

async function uploadProject(filesMap) {
  const fileCount = Object.keys(filesMap).length;
  if (fileCount === 0) {
    statusMsg.textContent = 'No deployable files found. All files were empty or excluded by security filters.';
    return;
  }

  statusMsg.textContent = `Security verified. Deploying ${fileCount} files to sandbox runner...`;
  linkCard.classList.remove('hidden');
  terminalOutput.textContent = `[Security Audit] Passed. Uploading ${fileCount} files...\n`;

  try {
    const res = await fetch('/api/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: filesMap })
    });

    const data = await res.json();
    if (!data.success) {
      throw new Error(data.error || 'Deployment failed.');
    }

    depIdEl.textContent = `ID: ${data.deploymentId}`;
    generatedUrlInput.value = data.link;
    openLinkBtn.href = data.link;

    if (data.qrCode) {
      qrImg.src = data.qrCode;
      qrContainer.classList.remove('hidden');
    }

    statusMsg.textContent = 'Project is live and accessible on any device worldwide!';
    terminalOutput.textContent += `[Sandbox] Internal port allocated: :${data.port}\n`;
    terminalOutput.textContent += `[Live Link] ${data.link}\n\n`;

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
    statusMsg.textContent = 'Security or Deployment Alert: ' + err.message;
    terminalOutput.textContent += `\n[Error] ${err.message}`;
  }
}

// Copy Action
copyBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(generatedUrlInput.value);
  copyBtn.textContent = 'Copied!';
  setTimeout(() => copyBtn.textContent = 'Copy Link', 2000);
});

// CLI Copy Buttons
document.querySelectorAll('.cli-copy').forEach(btn => {
  btn.addEventListener('click', () => {
    const text = btn.getAttribute('data-copy');
    navigator.clipboard.writeText(text);
    btn.textContent = 'Copied!';
    setTimeout(() => btn.textContent = 'Copy', 2000);
  });
});
