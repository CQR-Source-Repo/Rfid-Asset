/**
 * Handheld JWTs (deviceId claim) may only call mobile / public-location APIs.
 * Blocks device tokens from using the web asset/admin surface after license revoke.
 */
function rejectDeviceTokenOnWeb(req, res, next) {
  if (!req.user?.deviceId) return next();

  const url = String(req.originalUrl || req.url || '');
  const allowed =
    url.startsWith('/api/mobile')
    || url.startsWith('/api/public/locations')
    || url.startsWith('/api/auth/');

  if (allowed) return next();

  return res.status(403).json({
    status: false,
    code: 'DEVICE_TOKEN_NOT_ALLOWED',
    message: 'This token is bound to a handheld device and cannot call web APIs.',
  });
}

module.exports = rejectDeviceTokenOnWeb;
