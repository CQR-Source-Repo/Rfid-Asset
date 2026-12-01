const locationQueryService = require('../services/locationQueryService');
const assetQueryService = require('../services/assetQueryService');
const { locationAllowed } = require('../lib/userAuthz');

/**
 * GET /api/public/locations
 * Android (requires a device-bound access token from POST /api/mobile/login).
 * Everything is scoped to the logged-in user's privileges (req.authz):
 * - No query: { list, tree } of the locations the user may see
 * - ?location=1 (or location_id): assets at that location (+ sub-locations) the user may see,
 *   with attributes limited to the device's display fields
 */
async function getLocationsForAndroid(req, res) {
  const locationParam = req.query.location ?? req.query.location_id;

  if (locationParam !== undefined && locationParam !== null && locationParam !== '') {
    const location = await locationQueryService.getLocationById(locationParam);
    if (!location) {
      return res.status(404).json({ status: false, message: 'Location not found' });
    }
    if (!locationAllowed(req.authz, location.id)) {
      return res.status(403).json({ status: false, message: 'Location not allowed for this user' });
    }

    const result = await assetQueryService.getAssetsByLocationId(locationParam, req.authz, req.device);
    if (result.error) {
      return res.status(400).json({ status: false, message: result.error });
    }

    return res.json({
      status: true,
      location,
      assets: result.assets,
      asset_count: result.assets.length,
      location_scope_ids: result.locationIds,
    });
  }

  const [list, tree] = await Promise.all([
    locationQueryService.getLocationList(req.authz),
    locationQueryService.getLocationTree(req.authz),
  ]);

  return res.json({
    status: true,
    list,
    tree,
  });
}

/**
 * GET /api/public/locations/list
 */
async function getLocationList(req, res) {
  const list = await locationQueryService.getLocationList(req.authz);
  return res.json({ status: true, data: list });
}

/**
 * GET /api/public/locations/tree
 */
async function getLocationTree(req, res) {
  const tree = await locationQueryService.getLocationTree(req.authz);
  return res.json({ status: true, data: tree });
}

module.exports = {
  getLocationsForAndroid,
  getLocationList,
  getLocationTree,
};
