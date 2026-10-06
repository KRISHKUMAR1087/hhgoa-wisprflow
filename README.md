# InstantShare - Folder & CLI Deployment Service

InstantShare is a minimal, network-agnostic deployment platform. Drop any project folder onto the website or use the CLI on your local desktop to immediately obtain a globally accessible, persistent link.

---

## 📁 Project Structure

```text
instantshare-platform/
│
├── package.json                   # Root scripts and workspace dependencies
│
├── frontend/                      # Web user interface
│   ├── public/
│   │   └── index.html             # Dropzone layout, live URL display & log stream
│   └── src/
│       ├── style.css              # Dark aesthetic, terminal layout & responsive UI
│       └── app.js                 # Directory scanner, filtering & upload engine
│
├── backend/                       # Deployment API and Ingress Gateway
│   └── src/
│       ├── server.js              # Express server + WebSocket multiplexer
│       ├── routes/
│       │   └── deploy.js          # POST /api/deploy endpoint
│       └── services/
│           ├── linkGenerator.js   # Generates network-agnostic shareable links
│           └── runner.js          # Unpacks folder, runs dev command & reverse proxies
│
├── cli/                           # Desktop CLI tool
│   └── bin/
│       └── instant.js             # 'instant share' & 'instant run' command executable
│
└── test-project/                  # Example test project to verify deployment
    ├── package.json
    └── server.js
```

---

## 🚀 Quickstart

### 1. Start the Platform Server
```bash
npm start
```
* **Dashboard:** [http://localhost:8080](http://localhost:8080)
* **Ingress Route:** `http://localhost:8080/s/:id/`

### 2. Deploy from the Web UI
1. Open [http://localhost:8080](http://localhost:8080) in your browser.
2. Drag and drop any project folder (e.g., `./test-project`) into the dropzone.
3. InstantShare filters out `node_modules` and `.git`, uploads the project, boots the dev process, and outputs a permanent, shareable link.

### 3. Deploy from the Desktop CLI

#### Mode A: Deploy a Local Folder
Uploads your folder to the runner and gives you a shareable link:
```bash
node cli/bin/instant.js run ./test-project
```

#### Mode B: Share an Already Running Dev Port
Connects an active local dev server (e.g. Vite or Next.js on port 3000) through a persistent tunnel that survives Wi-Fi and network changes:
```bash
node cli/bin/instant.js share 3000
```
