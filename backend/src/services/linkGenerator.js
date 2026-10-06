const crypto = require('crypto');

/**
 * Generates network-agnostic, globally shareable links
 * Works across network transitions (Wi-Fi, cellular, different subnets)
 */
function generateLink(req) {
  const deploymentId = 'dep-' + crypto.randomBytes(3).toString('hex');
  const host = req.get('host');
  const protocol = req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';

  // Network-agnostic URL format bound to ingress host
  const link = `${protocol}://${host}/s/${deploymentId}/`;

  return { deploymentId, link };
}

module.exports = { generateLink };
