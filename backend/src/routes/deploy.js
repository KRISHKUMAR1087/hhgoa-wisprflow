const express = require('express');
const router = express.Router();
const QRCode = require('qrcode');
const { generateLink } = require('../services/linkGenerator');
const { deployProject, stopDeployment, listActiveDeployments } = require('../services/runner');

// POST /api/deploy (Web or CLI folder deploy)
router.post('/deploy', async (req, res) => {
  const { files, framework } = req.body;
  if (!files || Object.keys(files).length === 0) {
    return res.status(400).json({ error: 'No files provided in uploaded folder.' });
  }

  // 1. Generate link
  const { deploymentId, link } = generateLink(req);

  // 2. Generate QR code Data URL for mobile testing
  let qrCodeData = null;
  try {
    qrCodeData = await QRCode.toDataURL(link, { margin: 2, scale: 4 });
  } catch (e) {
    console.error('QR generation error:', e);
  }

  // 3. Unpack and launch runner
  const deployment = await deployProject(deploymentId, files, { framework });

  res.json({
    success: true,
    deploymentId,
    link,
    qrCode: qrCodeData,
    port: deployment.port,
    fileCount: Object.keys(files).length
  });
});

// GET /api/deployments (Status & metrics endpoint)
router.get('/deployments', (req, res) => {
  res.json({
    deployments: listActiveDeployments(),
    count: listActiveDeployments().length
  });
});

// DELETE /api/deployments/:id (Tear down running project)
router.delete('/deployments/:id', (req, res) => {
  const stopped = stopDeployment(req.params.id);
  res.json({ success: stopped });
});

module.exports = router;
