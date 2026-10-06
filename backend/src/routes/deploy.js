const express = require('express');
const router = express.Router();
const { generateLink } = require('../services/linkGenerator');
const { deployProject } = require('../services/runner');

// POST /api/deploy (Accepts folder files from Web or CLI)
router.post('/deploy', (req, res) => {
  const { files } = req.body;
  if (!files || Object.keys(files).length === 0) {
    return res.status(400).json({ error: 'No files provided in uploaded folder.' });
  }

  // 1. Generate network-agnostic link
  const { deploymentId, link } = generateLink(req);

  // 2. Unpack & spin up sandbox runner
  const deployment = deployProject(deploymentId, files);

  // 3. Return shareable URL
  res.json({
    success: true,
    deploymentId,
    link,
    port: deployment.port
  });
});

module.exports = router;
