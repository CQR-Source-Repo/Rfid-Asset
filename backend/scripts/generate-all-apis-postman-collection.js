/**
 * Builds one Postman v2.1 collection covering every RFID Asset API.
 * Reuses request bodies/tests from the existing Readers and Android collections.
 *
 *   node backend/scripts/generate-all-apis-postman-collection.js
 */
const fs = require('fs');
const path = require('path');

const POSTMAN_DIR = path.join(__dirname, '..', 'postman');
const OUT_FILE = path.join(POSTMAN_DIR, 'RFID Asset — All APIs.postman_collection.json');
const READERS_FILE = path.join(POSTMAN_DIR, 'RFID Asset — Readers & Floor Plan.postman_collection.json');
const ANDROID_FILE = path.join(POSTMAN_DIR, 'RFID Asset — Android Mobile APIs.postman_collection.json');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function jsonBody(obj) {
  return {
    mode: 'raw',
    raw: JSON.stringify(obj, null, 2),
    options: { raw: { language: 'json' } },
  };
}

function formBody(fields) {
  return {
    mode: 'formdata',
    formdata: fields.map((f) => ({
      key: f.key,
      type: f.type || 'text',
      value: f.value,
      src: f.src,
      description: f.description,
      disabled: f.disabled,
    })),
  };
}

function urlObj(rawPath, query) {
  const pathOnly = rawPath.split('?')[0];
  const parts = pathOnly.replace(/^\//, '').split('/').filter(Boolean);
  const q = (query || []).filter(Boolean);
  const qs = q
    .filter((item) => !item.disabled)
    .map((item) => `${encodeURIComponent(item.key)}=${item.value ?? ''}`)
    .join('&');
  return {
    raw: `{{baseUrl}}${pathOnly}${qs ? `?${qs}` : ''}`,
    host: ['{{baseUrl}}'],
    path: parts,
    query: q.length ? q : undefined,
  };
}

function event(listen, lines) {
  return {
    listen,
    script: { type: 'text/javascript', exec: Array.isArray(lines) ? lines : [lines] },
  };
}

function saveVar(code, varName, expr) {
  return event('test', [
    `if (pm.response.code === ${code}) {`,
    '  const data = pm.response.json();',
    `  const value = ${expr};`,
    `  if (value != null && value !== '') pm.collectionVariables.set('${varName}', String(value));`,
    '}',
  ]);
}

function saveTokens() {
  return event('test', [
    'if (pm.response.code === 200) {',
    '  const data = pm.response.json();',
    "  if (data.accessToken) pm.collectionVariables.set('accessToken', data.accessToken);",
    "  if (data.refreshToken) pm.collectionVariables.set('refreshToken', data.refreshToken);",
    "  if (data.user && data.user.id) pm.collectionVariables.set('userId', String(data.user.id));",
    '}',
  ]);
}

function req(opts) {
  const method = opts.method || 'GET';
  const headers = [];
  if (opts.body && opts.body.mode === 'raw') {
    headers.push({ key: 'Content-Type', value: 'application/json' });
  }
  const item = {
    name: opts.name,
    request: {
      method,
      header: headers,
      url: urlObj(opts.path, opts.query),
    },
    response: [],
  };
  if (opts.description) item.request.description = opts.description;
  if (opts.body) item.request.body = opts.body;
  if (opts.auth) item.request.auth = opts.auth;
  const events = [];
  if (opts.prerequest) events.push(event('prerequest', opts.prerequest));
  if (opts.tests) events.push(event('test', opts.tests));
  if (opts.save) events.push(opts.save);
  if (events.length) item.event = events;
  return item;
}

function folder(name, items, opts = {}) {
  const out = { name, item: items };
  if (opts.description) out.description = opts.description;
  if (opts.auth) out.auth = opts.auth;
  return out;
}

const NOAUTH = { type: 'noauth' };
const BEARER = {
  type: 'bearer',
  bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }],
};

function q(key, value, disabled) {
  return { key, value: value == null ? '' : String(value), disabled: Boolean(disabled) };
}

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function findFolder(collection, name) {
  return (collection.item || []).find((item) => item.name === name);
}

function cloneFolder(collection, name, rename) {
  const src = findFolder(collection, name);
  if (!src) throw new Error(`Folder "${name}" not found in ${collection.info.name}`);
  const copy = clone(src);
  if (rename) copy.name = rename;
  return copy;
}

function addLicenseRequests(readersFolder) {
  const items = readersFolder.item || [];
  if (items.some((i) => i.name === 'Issue reader license')) return readersFolder;
  items.push(
    req({
      name: 'Issue reader license',
      method: 'POST',
      path: '/api/readers/{{readerId}}/license',
      auth: BEARER,
      description:
        'Super Admin. Uses Bearer JWT (not X-Auth-Token). Issues a fixed-reader license slot.',
    }),
    req({
      name: 'Revoke reader license',
      method: 'DELETE',
      path: '/api/readers/{{readerId}}/license',
      auth: BEARER,
      description: 'Super Admin. Uses Bearer JWT. Clears license_issued_at.',
    }),
  );
  readersFolder.item = items;
  return readersFolder;
}

function webAuthFolder() {
  return folder(
    '01 Web Auth',
    [
      req({
        name: 'Login',
        method: 'POST',
        path: '/api/auth/login',
        auth: NOAUTH,
        body: jsonBody({ username: '{{username}}', password: '{{password}}' }),
        save: saveTokens(),
        description:
          'Public. Set collection variables `username` and `password`. Saves `accessToken`, `refreshToken`, and `userId`.\n\n409 `SESSION_EXISTS` if this user already has an active web session. Re-run with `{ "forceLogin": true }` to sign the other session out.\n\nUse this token for web APIs. Handheld tokens from Mobile Login cannot call web APIs (`DEVICE_TOKEN_NOT_ALLOWED`).',
      }),
      req({
        name: 'Login (force)',
        method: 'POST',
        path: '/api/auth/login',
        auth: NOAUTH,
        body: jsonBody({
          username: '{{username}}',
          password: '{{password}}',
          forceLogin: true,
        }),
        save: saveTokens(),
        description: 'Public. Signs out other active web sessions for this user, then returns new tokens.',
      }),
      req({
        name: 'Me',
        method: 'GET',
        path: '/api/auth/me',
        description: 'Current user from the Bearer access token.',
      }),
      req({
        name: 'Refresh Token',
        method: 'POST',
        path: '/api/auth/refresh-token',
        auth: NOAUTH,
        body: jsonBody({ refreshToken: '{{refreshToken}}' }),
        save: saveTokens(),
        description:
          'Public. Exchanges a valid refresh token for a new access token. The refresh token is rotated — save BOTH new tokens. Access token default lifetime 15m; refresh token 7d.',
      }),
      req({
        name: 'Logout',
        method: 'POST',
        path: '/api/auth/logout',
        auth: NOAUTH,
        body: jsonBody({ refreshToken: '{{refreshToken}}' }),
        description: 'Public. Revokes the refresh-token session. Bearer is optional.',
      }),
      req({
        name: 'Protected sample',
        method: 'GET',
        path: '/api/auth/protected-sample',
        description: 'Admin / super_admin sample protected route.',
      }),
    ],
    { description: 'Web-app JWT login. Run Login before other web folders.' },
  );
}

function brandingFolder() {
  return folder('02 Site Branding', [
    req({
      name: 'Get branding',
      method: 'GET',
      path: '/api/site-branding',
      auth: NOAUTH,
      description: 'Public. Login-page branding: app_name, app_subtitle, logo_url, favicon_url, theme.',
    }),
    req({
      name: 'Update branding',
      method: 'PUT',
      path: '/api/site-branding',
      body: formBody([
        { key: 'app_name', value: 'RFID Asset' },
        { key: 'app_subtitle', value: 'Management System' },
        { key: 'theme', value: 'blue', description: 'blue | purple' },
        { key: 'image', type: 'file', src: [], description: 'Optional logo' },
        { key: 'favicon', type: 'file', src: [], description: 'Optional favicon' },
        { key: 'remove_logo', value: 'false' },
        { key: 'remove_favicon', value: 'false' },
      ]),
      description: 'Super Admin. multipart/form-data.',
    }),
  ]);
}

function locationsFolder() {
  return folder('03 Locations', [
    req({ name: 'List locations', path: '/api/locations', description: 'Flat list with parent_name and location_type_name. Scoped to the user.' }),
    req({ name: 'Location tree', path: '/api/locations/tree' }),
    req({ name: 'Get location', path: '/api/locations/{{locationId}}' }),
    req({
      name: 'Create location',
      method: 'POST',
      path: '/api/locations',
      body: jsonBody({
        name: 'Postman Warehouse',
        description: 'Created from Postman',
        parent_id: null,
        location_type_id: '{{locationTypeId}}',
      }),
      save: saveVar(201, 'locationId', 'data.id'),
      description: 'JSON create. 409 LOCATION_NAME_CONFIRM if the name exists under another parent; retry with confirm_generated_name=true.',
    }),
    req({
      name: 'Create location (multipart)',
      method: 'POST',
      path: '/api/locations',
      body: formBody([
        { key: 'name', value: 'Postman Warehouse Image' },
        { key: 'description', value: 'Created from Postman' },
        { key: 'parent_id', value: '' },
        { key: 'location_type_id', value: '{{locationTypeId}}' },
        { key: 'image', type: 'file', src: [] },
      ]),
      save: saveVar(201, 'locationId', 'data.id'),
    }),
    req({
      name: 'Update location',
      method: 'PUT',
      path: '/api/locations/{{locationId}}',
      body: jsonBody({
        name: 'Postman Warehouse',
        description: 'Updated from Postman',
        parent_id: null,
        location_type_id: '{{locationTypeId}}',
      }),
    }),
    req({
      name: 'Upload location image',
      method: 'POST',
      path: '/api/locations/{{locationId}}/image',
      body: formBody([{ key: 'image', type: 'file', src: [] }]),
    }),
    req({ name: 'Delete location image', method: 'DELETE', path: '/api/locations/{{locationId}}/image' }),
    req({
      name: 'Bulk delete locations',
      method: 'DELETE',
      path: '/api/locations/bulk',
      body: jsonBody({ ids: ['{{locationId}}'] }),
      description: 'Fails if assets are still assigned to the location or its children.',
    }),
    req({ name: 'Delete location', method: 'DELETE', path: '/api/locations/{{locationId}}' }),
  ]);
}

function locationTypesFolder() {
  return folder('04 Location Types', [
    req({ name: 'List location types', path: '/api/location-types' }),
    req({
      name: 'Create location type',
      method: 'POST',
      path: '/api/location-types',
      body: jsonBody({ name: 'Postman Site', description: 'Created from Postman' }),
      save: saveVar(201, 'locationTypeId', 'data.id'),
    }),
    req({
      name: 'Update location type',
      method: 'PUT',
      path: '/api/location-types/{{locationTypeId}}',
      body: jsonBody({ name: 'Postman Site', description: 'Updated from Postman' }),
    }),
    req({
      name: 'Bulk delete location types',
      method: 'DELETE',
      path: '/api/location-types/bulk',
      body: jsonBody({ ids: ['{{locationTypeId}}'] }),
    }),
    req({ name: 'Delete location type', method: 'DELETE', path: '/api/location-types/{{locationTypeId}}' }),
  ]);
}

function assetTypesFolder() {
  return folder('05 Asset Types', [
    req({ name: 'List asset types', path: '/api/asset-types' }),
    req({ name: 'Get asset type', path: '/api/asset-types/{{assetTypeId}}' }),
    req({
      name: 'Create asset type',
      method: 'POST',
      path: '/api/asset-types',
      body: jsonBody({
        name: 'Postman Laptop',
        description: 'Created from Postman',
        parent_id: null,
        attributes: [{ name: 'manufacturer', attr_type: 'text', default_value: '' }],
      }),
      save: saveVar(201, 'assetTypeId', 'data.id'),
    }),
    req({
      name: 'Update asset type',
      method: 'PUT',
      path: '/api/asset-types/{{assetTypeId}}',
      body: jsonBody({ name: 'Postman Laptop', description: 'Updated from Postman' }),
    }),
    req({
      name: 'Upload asset type image',
      method: 'POST',
      path: '/api/asset-types/{{assetTypeId}}/image',
      body: formBody([{ key: 'image', type: 'file', src: [] }]),
    }),
    req({ name: 'Delete asset type image', method: 'DELETE', path: '/api/asset-types/{{assetTypeId}}/image' }),
    req({ name: 'List attributes', path: '/api/asset-types/{{assetTypeId}}/attributes' }),
    req({
      name: 'Create attribute',
      method: 'POST',
      path: '/api/asset-types/{{assetTypeId}}/attributes',
      body: jsonBody({
        name: 'model',
        attr_type: 'text',
        default_value: '',
        list_options: [],
      }),
      save: saveVar(201, 'attributeId', 'data.id'),
      description: 'attr_type: text | number | date | list. list requires list_options[].',
    }),
    req({
      name: 'Update attribute',
      method: 'PUT',
      path: '/api/asset-types/{{assetTypeId}}/attributes/{{attributeId}}',
      body: jsonBody({ name: 'model', attr_type: 'text', default_value: '', list_options: [] }),
    }),
    req({
      name: 'Delete attribute',
      method: 'DELETE',
      path: '/api/asset-types/{{assetTypeId}}/attributes/{{attributeId}}',
    }),
    req({
      name: 'Bulk delete asset types',
      method: 'DELETE',
      path: '/api/asset-types/bulk',
      body: jsonBody({ ids: ['{{assetTypeId}}'] }),
    }),
    req({ name: 'Delete asset type', method: 'DELETE', path: '/api/asset-types/{{assetTypeId}}' }),
    req({
      name: 'Attribute list',
      path: '/api/attribute-list',
      query: [q('asset_type_id', '{{assetTypeId}}', true)],
      description: 'Unique attribute definitions for column picker / privileges.',
    }),
  ]);
}

function assetsFolder() {
  return folder('06 Assets', [
    req({
      name: 'List assets',
      path: '/api/assets',
      query: [
        q('search', '', true),
        q('location_id', '{{locationId}}', true),
        q('asset_type_id', '{{assetTypeId}}', true),
        q('page', '1', true),
        q('limit', '25', true),
        q('asset_inventory_status', '', true),
        q('rfid_status', '', true),
        q('sort', '', true),
        q('sort_dir', 'asc', true),
      ],
      description: 'Pagination applies only when both page and limit are sent.',
    }),
    req({
      name: 'Asset dropdown',
      path: '/api/assets/dropdown',
      query: [
        q('search', '', true),
        q('location_id', '{{locationId}}', true),
        q('asset_type_id', '{{assetTypeId}}', true),
        q('limit', '50', true),
        q('no_rfid', 'true', true),
      ],
    }),
    req({ name: 'Get asset', path: '/api/assets/{{assetId}}' }),
    req({
      name: 'Create asset',
      method: 'POST',
      path: '/api/assets',
      body: jsonBody({
        asset_code: 'PM-10001',
        name: 'Postman Asset',
        asset_type_id: '{{assetTypeId}}',
        current_location_id: '{{locationId}}',
        status: 'Active',
        description: 'Created from Postman',
        rfid_tag: '',
        tag_type_id: '{{tagTypeId}}',
        vendor_id: '{{vendorId}}',
        asset_inventory_status: 'pending',
      }),
      save: saveVar(201, 'assetId', 'data.id || data.asset?.id'),
    }),
    req({
      name: 'Create asset (multipart)',
      method: 'POST',
      path: '/api/assets',
      body: formBody([
        { key: 'asset_code', value: 'PM-10002' },
        { key: 'name', value: 'Postman Asset Image' },
        { key: 'asset_type_id', value: '{{assetTypeId}}' },
        { key: 'current_location_id', value: '{{locationId}}' },
        { key: 'status', value: 'Active' },
        { key: 'image', type: 'file', src: [] },
      ]),
      save: saveVar(201, 'assetId', 'data.id || data.asset?.id'),
    }),
    req({
      name: 'Update asset',
      method: 'PUT',
      path: '/api/assets/{{assetId}}',
      body: jsonBody({
        name: 'Postman Asset',
        current_location_id: '{{locationId}}',
        status: 'Active',
        description: 'Updated from Postman',
      }),
    }),
    req({ name: 'Get asset attributes', path: '/api/assets/{{assetId}}/attributes' }),
    req({
      name: 'Save asset attributes',
      method: 'PUT',
      path: '/api/assets/{{assetId}}/attributes',
      body: jsonBody({ values: [{ attribute_id: '{{attributeId}}', value: 'Dell' }] }),
    }),
    req({
      name: 'Upload asset image',
      method: 'POST',
      path: '/api/assets/{{assetId}}/image',
      body: formBody([{ key: 'image', type: 'file', src: [] }]),
    }),
    req({ name: 'Delete asset image', method: 'DELETE', path: '/api/assets/{{assetId}}/image' }),
    req({
      name: 'Bulk delete assets',
      method: 'DELETE',
      path: '/api/assets/bulk',
      body: jsonBody({ ids: ['{{assetId}}'] }),
    }),
    req({ name: 'Delete asset', method: 'DELETE', path: '/api/assets/{{assetId}}' }),
  ]);
}

function movementsFolder() {
  return folder('07 Movements', [
    req({
      name: 'List movements',
      path: '/api/movements',
      query: [
        q('asset_id', '{{assetId}}', true),
        q('search', '', true),
        q('page', '1', true),
        q('limit', '25', true),
      ],
    }),
    req({
      name: 'Asset movements',
      path: '/api/movements/asset/{{assetId}}',
      query: [q('search', '', true), q('page', '1', true), q('limit', '25', true)],
    }),
  ]);
}

function dashboardFolder() {
  return folder('08 Dashboard', [
    req({
      name: 'Dashboard',
      path: '/api/dashboard',
      query: [q('location', '{{locationId}}', true), q('year', '2026', true)],
    }),
    req({ name: 'Dashboard location detail', path: '/api/dashboard/location/{{locationId}}' }),
    req({
      name: 'Upload dashboard map image',
      method: 'PUT',
      path: '/api/dashboard/map-image',
      body: formBody([{ key: 'image', type: 'file', src: [] }]),
    }),
    req({ name: 'Delete dashboard map image', method: 'DELETE', path: '/api/dashboard/map-image' }),
  ]);
}

function rfidBufferFolder() {
  return folder('09 RFID Scan Buffer', [
    req({
      name: 'Post scanned tag',
      method: 'POST',
      path: '/api/rfid/scan',
      body: jsonBody({ tag: '{{rfid}}' }),
    }),
    req({ name: 'Get scanned tags', path: '/api/rfid/tags' }),
    req({ name: 'Remove scanned tag', method: 'DELETE', path: '/api/rfid/tags/{{rfid}}' }),
    req({ name: 'Clear scanned tags', method: 'DELETE', path: '/api/rfid/tags' }),
  ]);
}

function importFolder() {
  const locRows = [{ name: 'Import Warehouse', parent_name: '', description: 'From Postman' }];
  const typeRows = [{ name: 'Import Laptop', parent_name: '', description: 'From Postman' }];
  const assetRows = [
    {
      asset_code: 'IMP-10001',
      name: 'Imported Asset',
      asset_type: 'Import Laptop',
      location: 'Import Warehouse',
      status: 'Active',
    },
  ];
  return folder('10 Import', [
    req({ name: 'Preview locations', method: 'POST', path: '/api/import/locations/preview', body: jsonBody({ rows: locRows }) }),
    req({ name: 'Execute locations', method: 'POST', path: '/api/import/locations/execute', body: jsonBody({ rows: locRows }) }),
    req({ name: 'Check asset types', method: 'POST', path: '/api/import/asset-types/check', body: jsonBody({ rows: typeRows }) }),
    req({ name: 'Smart-fix asset types', method: 'POST', path: '/api/import/asset-types/smartfix', body: jsonBody({ rows: typeRows }) }),
    req({ name: 'Preview asset types', method: 'POST', path: '/api/import/asset-types/preview', body: jsonBody({ rows: typeRows }) }),
    req({ name: 'Execute asset types', method: 'POST', path: '/api/import/asset-types/execute', body: jsonBody({ rows: typeRows }) }),
    req({ name: 'Check assets', method: 'POST', path: '/api/import/assets/check', body: jsonBody({ rows: assetRows }) }),
    req({ name: 'Smart-fix assets', method: 'POST', path: '/api/import/assets/smartfix', body: jsonBody({ rows: assetRows }) }),
    req({ name: 'Preview assets', method: 'POST', path: '/api/import/assets/preview', body: jsonBody({ rows: assetRows }) }),
    req({ name: 'Execute assets', method: 'POST', path: '/api/import/assets/execute', body: jsonBody({ rows: assetRows }) }),
  ]);
}

function usersFolder() {
  const privileges = {
    username: 'postman.user',
    email: 'postman.user@example.com',
    password: 'ChangeMe1',
    profile_type: 'admin',
    location_privileges: null,
    location_can_modify: true,
    location_can_delete: false,
    location_type_privileges: null,
    location_type_can_modify: true,
    location_type_can_delete: false,
    asset_type_privileges: null,
    asset_type_can_modify: true,
    asset_type_can_delete: false,
    asset_privileges: null,
    asset_can_modify: true,
    asset_can_delete: false,
  };
  return folder('11 Users', [
    req({ name: 'List users', path: '/api/users' }),
    req({ name: 'Get user', path: '/api/users/{{userId}}' }),
    req({
      name: 'Create user',
      method: 'POST',
      path: '/api/users',
      body: jsonBody(privileges),
      save: saveVar(201, 'createdUserId', 'data.id'),
      description: 'Password must be at least 8 characters and include a letter and a number.',
    }),
    req({
      name: 'Update user',
      method: 'PUT',
      path: '/api/users/{{createdUserId}}',
      body: jsonBody({ ...privileges, password: undefined, email: 'postman.user@example.com' }),
    }),
    req({
      name: 'Bulk delete users',
      method: 'DELETE',
      path: '/api/users/bulk',
      body: jsonBody({ ids: ['{{createdUserId}}'] }),
    }),
    req({ name: 'Delete user', method: 'DELETE', path: '/api/users/{{createdUserId}}' }),
  ]);
}

function rulesFolder() {
  const rule = {
    name: 'Postman missing alert',
    description: 'Created from Postman',
    filter_type: 'inventory',
    location_id: '{{locationId}}',
    include_sub_locations: true,
    asset_type_id: '{{assetTypeId}}',
    inventory_condition: 'missing',
    action_type: 'system_alert',
  };
  return folder('12 Rules', [
    req({
      name: 'List rules',
      path: '/api/rules',
      query: [q('search', '', true), q('page', '1', true), q('limit', '25', true)],
    }),
    req({ name: 'Get rule', path: '/api/rules/{{ruleId}}' }),
    req({
      name: 'Create rule',
      method: 'POST',
      path: '/api/rules',
      body: jsonBody(rule),
      save: saveVar(201, 'ruleId', 'data.id'),
    }),
    req({
      name: 'Update rule',
      method: 'PUT',
      path: '/api/rules/{{ruleId}}',
      body: jsonBody({ ...rule, is_active: true }),
    }),
    req({ name: 'Bulk delete rules', method: 'DELETE', path: '/api/rules/bulk', body: jsonBody({ ids: ['{{ruleId}}'] }) }),
    req({ name: 'Delete rule', method: 'DELETE', path: '/api/rules/{{ruleId}}' }),
  ]);
}

function alertsFolder() {
  return folder('13 Alerts', [
    req({ name: 'List alerts', path: '/api/alerts', query: [q('filter_type', '', true)] }),
    req({ name: 'Unread count', path: '/api/alerts/unread-count' }),
    req({ name: 'Mark alert read', method: 'PUT', path: '/api/alerts/{{alertId}}/read' }),
    req({
      name: 'Mark all alerts read',
      method: 'PUT',
      path: '/api/alerts/mark-read',
      query: [q('filter_type', '', true)],
    }),
    req({ name: 'Bulk delete alerts', method: 'DELETE', path: '/api/alerts/bulk', body: jsonBody({ ids: ['{{alertId}}'] }) }),
    req({ name: 'Delete alert', method: 'DELETE', path: '/api/alerts/{{alertId}}' }),
    req({ name: 'Clear alerts', method: 'DELETE', path: '/api/alerts' }),
  ]);
}

function reportsFolder() {
  const range = [q('from', '2026-01-01', true), q('to', '2026-12-31', true)];
  return folder('14 Reports', [
    req({ name: 'Inventory vs missing', path: '/api/reports/inventory-missing', query: range }),
    req({ name: 'Most transacted', path: '/api/reports/most-transacted' }),
    req({ name: 'Unscanned locations', path: '/api/reports/unscanned-locations' }),
    req({ name: 'Assets by type', path: '/api/reports/assets-by-type', query: range }),
    req({ name: 'Assets by location', path: '/api/reports/assets-by-location', query: range }),
    req({ name: 'Tagging progress', path: '/api/reports/tagging-progress', query: range }),
    req({ name: 'Movement trend', path: '/api/reports/movement-trend', query: range }),
    req({ name: 'Status breakdown', path: '/api/reports/status-breakdown', query: range }),
    req({ name: 'Missing by location', path: '/api/reports/missing-by-location', query: range }),
    req({ name: 'Most active users', path: '/api/reports/most-active-users', query: range }),
    req({
      name: 'Overall report',
      method: 'POST',
      path: '/api/reports/overall',
      body: jsonBody({
        page: 1,
        limit: 25,
        sort: 'created_at',
        sort_dir: 'desc',
        search: '',
      }),
    }),
  ]);
}

function auditFolder() {
  return folder('15 Audit Logs', [
    req({
      name: 'List audit logs',
      path: '/api/audit-logs',
      query: [
        q('from', '', true),
        q('to', '', true),
        q('search', '', true),
        q('type', 'all', true),
        q('page', '1'),
        q('limit', '25'),
      ],
      description: 'Admin / super_admin only.',
    }),
    req({ name: 'Audit log count', path: '/api/audit-logs/count' }),
  ]);
}

function tagTypesFolder() {
  return folder('16 Tag Types', [
    req({ name: 'List tag types', path: '/api/tag-types' }),
    req({
      name: 'Create tag type',
      method: 'POST',
      path: '/api/tag-types',
      body: jsonBody({ name: 'Postman UHF', description: 'Created from Postman' }),
      save: saveVar(201, 'tagTypeId', 'data.id'),
    }),
    req({
      name: 'Update tag type',
      method: 'PUT',
      path: '/api/tag-types/{{tagTypeId}}',
      body: jsonBody({ name: 'Postman UHF', description: 'Updated from Postman' }),
    }),
    req({ name: 'List recommendations', path: '/api/tag-types/recommendations' }),
    req({ name: 'Recommend for asset type', path: '/api/tag-types/recommend/{{assetTypeId}}' }),
    req({
      name: 'Save recommendation',
      method: 'POST',
      path: '/api/tag-types/recommendations',
      body: jsonBody({ asset_type_id: '{{assetTypeId}}', tag_type_id: '{{tagTypeId}}', reason: 'Postman' }),
    }),
    req({
      name: 'Delete recommendation',
      method: 'DELETE',
      path: '/api/tag-types/recommendations/{{assetTypeId}}',
    }),
    req({ name: 'Bulk delete tag types', method: 'DELETE', path: '/api/tag-types/bulk', body: jsonBody({ ids: ['{{tagTypeId}}'] }) }),
    req({ name: 'Delete tag type', method: 'DELETE', path: '/api/tag-types/{{tagTypeId}}' }),
  ]);
}

function vendorsFolder() {
  const vendor = {
    name: 'Postman Vendor',
    contact: 'IT Desk',
    email: 'vendor@example.com',
    phone: '+91 98765 43210',
    website: 'https://example.com',
    description: 'Created from Postman',
  };
  return folder('17 Vendors', [
    req({ name: 'List vendors', path: '/api/vendors' }),
    req({ name: 'Get vendor', path: '/api/vendors/{{vendorId}}' }),
    req({
      name: 'Create vendor',
      method: 'POST',
      path: '/api/vendors',
      body: jsonBody(vendor),
      save: saveVar(201, 'vendorId', 'data.id'),
    }),
    req({ name: 'Update vendor', method: 'PUT', path: '/api/vendors/{{vendorId}}', body: jsonBody(vendor) }),
    req({ name: 'Bulk delete vendors', method: 'DELETE', path: '/api/vendors/bulk', body: jsonBody({ ids: ['{{vendorId}}'] }) }),
    req({ name: 'Delete vendor', method: 'DELETE', path: '/api/vendors/{{vendorId}}' }),
  ]);
}

function depreciationFolder() {
  return folder('18 Depreciation', [
    req({ name: 'List rules', path: '/api/depreciation/rules' }),
    req({
      name: 'Create rule',
      method: 'POST',
      path: '/api/depreciation/rules',
      body: jsonBody({
        asset_type_id: '{{assetTypeId}}',
        method: 'SLM',
        useful_life_years: 5,
        depreciation_rate: 20,
        salvage_value: 0,
        effective_from: '2026-01-01',
        stop_on_disposal: true,
        partial_year: false,
      }),
      save: saveVar(201, 'depRuleId', 'data.id'),
    }),
    req({
      name: 'Update rule',
      method: 'PUT',
      path: '/api/depreciation/rules/{{depRuleId}}',
      body: jsonBody({
        method: 'SLM',
        useful_life_years: 5,
        depreciation_rate: 20,
        salvage_value: 0,
        effective_from: '2026-01-01',
        stop_on_disposal: true,
        partial_year: false,
        is_active: true,
      }),
    }),
    req({ name: 'Delete rule', method: 'DELETE', path: '/api/depreciation/rules/{{depRuleId}}' }),
    req({ name: 'Get asset financials', path: '/api/depreciation/financials/{{assetId}}' }),
    req({
      name: 'Save asset financials',
      method: 'POST',
      path: '/api/depreciation/financials',
      body: jsonBody({
        asset_id: '{{assetId}}',
        purchase_cost: 100000,
        salvage_value: 5000,
        purchase_date: '2026-01-15',
      }),
    }),
    req({
      name: 'Bulk save financials',
      method: 'POST',
      path: '/api/depreciation/financials/bulk',
      body: jsonBody({
        asset_type_id: '{{assetTypeId}}',
        purchase_cost: 100000,
        salvage_value: 5000,
        purchase_date: '2026-01-15',
      }),
    }),
    req({
      name: 'Run monthly depreciation',
      method: 'POST',
      path: '/api/depreciation/run-monthly',
      body: jsonBody({ asset_type_id: '{{assetTypeId}}', run_date: '2026-12-01' }),
      description: 'Returns run_code, processed, total_depreciation. History list saves depRunId.',
    }),
    req({
      name: 'Depreciation history',
      path: '/api/depreciation/history',
      save: event('test', [
        'if (pm.response.code === 200) {',
        '  const rows = pm.response.json();',
        "  if (Array.isArray(rows) && rows[0] && rows[0].id != null) pm.collectionVariables.set('depRunId', String(rows[0].id));",
        '}',
      ]),
    }),
    req({ name: 'History entries', path: '/api/depreciation/history/{{depRunId}}/entries' }),
    req({ name: 'Depreciation audit', path: '/api/depreciation/audit' }),
    req({
      name: 'Calculate schedule',
      method: 'POST',
      path: '/api/depreciation/calculate',
      body: jsonBody({
        purchase_cost: 100000,
        salvage_value: 5000,
        method: 'SLM',
        depreciation_rate: 20,
        useful_life_years: 5,
        project_years: 5,
      }),
      description: 'No DB write. method: SLM | WDV | Declining Balance.',
    }),
  ]);
}

function handheldFolder() {
  return folder('19 Handheld Devices', [
    req({ name: 'List handheld devices', path: '/api/handheld-devices' }),
    req({
      name: 'Mobile attributes',
      path: '/api/handheld-devices/mobile/attributes',
      query: [q('device_name', '{{deviceName}}')],
      description: 'Used by the Android app. Requires a Bearer token (web or device).',
    }),
    req({ name: 'Get handheld device', path: '/api/handheld-devices/{{handheldId}}' }),
    req({ name: 'Get device attributes', path: '/api/handheld-devices/{{handheldId}}/attributes' }),
    req({
      name: 'Create handheld device',
      method: 'POST',
      path: '/api/handheld-devices',
      body: jsonBody({
        name: '{{deviceName}}',
        description: 'Created from Postman',
        platform: 'android',
        is_active: true,
      }),
      save: saveVar(201, 'handheldId', 'data.id'),
    }),
    req({
      name: 'Update handheld device',
      method: 'PUT',
      path: '/api/handheld-devices/{{handheldId}}',
      body: jsonBody({
        name: '{{deviceName}}',
        description: 'Updated from Postman',
        platform: 'android',
        is_active: true,
      }),
    }),
    req({
      name: 'Save device attributes',
      method: 'PUT',
      path: '/api/handheld-devices/{{handheldId}}/attributes',
      body: jsonBody({ attribute_ids: ['{{attributeId}}'] }),
    }),
    req({
      name: 'Issue handheld license',
      method: 'POST',
      path: '/api/handheld-devices/{{handheldId}}/license',
      description: 'Super Admin.',
    }),
    req({
      name: 'Revoke handheld license',
      method: 'DELETE',
      path: '/api/handheld-devices/{{handheldId}}/license',
      description: 'Super Admin.',
    }),
    req({ name: 'Delete handheld device', method: 'DELETE', path: '/api/handheld-devices/{{handheldId}}' }),
  ]);
}

function unassignedFolder() {
  return folder('20 Unassigned Tags', [
    req({
      name: 'List unassigned tags',
      path: '/api/unassigned-tags',
      query: [
        q('search', '', true),
        q('location_id', '{{locationId}}', true),
        q('zone_id', '{{zoneId}}', true),
      ],
    }),
    req({ name: 'Get unassigned tag', path: '/api/unassigned-tags/{{unassignedTagId}}' }),
    req({
      name: 'Assign unassigned tag',
      method: 'POST',
      path: '/api/unassigned-tags/{{unassignedTagId}}/assign',
      body: jsonBody({ asset_id: '{{assetId}}' }),
    }),
    req({ name: 'Delete unassigned tag', method: 'DELETE', path: '/api/unassigned-tags/{{unassignedTagId}}' }),
  ]);
}

function licenseFolder() {
  return folder('21 Site License', [
    req({ name: 'Get site license', path: '/api/site-license' }),
    req({
      name: 'Update site license',
      method: 'PUT',
      path: '/api/site-license',
      body: jsonBody({
        asset_limit: null,
        max_handheld: null,
        max_fixed: null,
        expires_at: null,
      }),
      description: 'Super Admin. Null / empty limits mean unlimited. expires_at is YYYY-MM-DD or empty.',
    }),
  ]);
}

function collectRequests(items, acc = []) {
  for (const item of items || []) {
    if (item.item) collectRequests(item.item, acc);
    else acc.push(item);
  }
  return acc;
}

function requestKey(item) {
  const method = (item.request?.method || 'GET').toUpperCase();
  const raw = item.request?.url?.raw || '';
  const pathOnly = raw.replace('{{baseUrl}}', '').split('?')[0];
  return `${method} ${pathOnly}`;
}

function buildCollection() {
  const readers = loadJson(READERS_FILE);
  const android = loadJson(ANDROID_FILE);

  const rfidFolders = [
    'Zones',
    'Readers',
    'Tag Reads',
    'Tag Presence',
    'Reader Status',
    'RFID Dashboard',
    'Floor Layout & Plans',
    'Services',
  ].map((name) => cloneFolder(readers, name));

  addLicenseRequests(rfidFolders.find((f) => f.name === 'Readers'));

  const androidAuth = cloneFolder(android, 'Auth', '22 Mobile Auth');
  const androidFolders = [
    ['Catalog Download', '23 Mobile Catalog'],
    ['Dashboard Sync', '24 Mobile Sync'],
    ['Tag Assign', '25 Mobile Tag Assign'],
    ['Asset Details & Edit', '26 Mobile Asset Edit'],
    ['RFID Scan Buffer', '27 Mobile RFID Buffer'],
  ].map(([from, to]) => cloneFolder(android, from, to));

  const collection = {
    info: {
      _postman_id: '9c4e1a72-6b80-4d3f-a1e5-rfid-all-apis',
      name: 'RFID Asset — All APIs',
      description: [
        'Complete RFID Asset API collection: web app, Android handheld, and RFID middleware / readers.',
        '',
        '**Base URL**',
        'Set collection variable `baseUrl` (default `http://localhost:5004`).',
        '',
        '**Web APIs (folders 01–21)**',
        '1. Set `username` and `password`.',
        '2. Run **01 Web Auth → Login**. It saves `accessToken` and `refreshToken`.',
        '3. Other web requests send `Authorization: Bearer {{accessToken}}`.',
        '4. Access tokens expire (default 15m). On 401 / 403 `TOKEN_EXPIRED`, run **Refresh Token** (saves BOTH new tokens — the refresh token rotates) and retry.',
        '',
        '**Android APIs (folders 22–27)**',
        'Handheld lookup is public. Mobile Login requires a registered, licensed `deviceName`.',
        'Device-bound tokens can call `/api/mobile`, `/api/public/locations`, and `/api/auth/*` only.',
        'Re-run **01 Web Auth → Login** before web folders after a mobile login.',
        '',
        '**RFID middleware (Zones, Readers, Tag Reads, …)**',
        'These accept `X-Auth-Token: {{apiKey}}` (`RFID_API_KEYS`) or a web Bearer token.',
        'If `apiKey` is set, the collection pre-request script adds `X-Auth-Token` on middleware routes.',
        'Reader/handheld license issue-revoke needs a Super Admin Bearer token.',
        '',
        'Create requests save returned ids into collection variables.',
      ].join('\n'),
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    event: [
      {
        listen: 'prerequest',
        script: {
          type: 'text/javascript',
          exec: [
            "const apiKey = String(pm.collectionVariables.get('apiKey') || '').trim();",
            'if (!apiKey) return;',
            "const raw = String(pm.request.url);",
            "const path = raw.replace(pm.collectionVariables.get('baseUrl') || '', '');",
            'const prefixes = [',
            "  '/api/zones', '/api/readers', '/api/tag-reads', '/api/tag-presence',",
            "  '/api/reader-status', '/api/rfid-dashboard', '/api/floor-layout',",
            "  '/api/floor-plans', '/api/services'",
            '];',
            'if (prefixes.some((p) => path === p || path.startsWith(p + "/") || path.startsWith(p + "?"))) {',
            "  pm.request.headers.upsert({ key: 'X-Auth-Token', value: apiKey });",
            '}',
          ],
        },
      },
    ],
    auth: BEARER,
    item: [
      webAuthFolder(),
      brandingFolder(),
      locationsFolder(),
      locationTypesFolder(),
      assetTypesFolder(),
      assetsFolder(),
      movementsFolder(),
      dashboardFolder(),
      rfidBufferFolder(),
      importFolder(),
      usersFolder(),
      rulesFolder(),
      alertsFolder(),
      reportsFolder(),
      auditFolder(),
      tagTypesFolder(),
      vendorsFolder(),
      depreciationFolder(),
      handheldFolder(),
      unassignedFolder(),
      licenseFolder(),
      androidAuth,
      ...androidFolders,
      folder(
        '28 RFID Middleware',
        rfidFolders,
        {
          description:
            'Zones, readers, tag reads, presence, reader status, RFID dashboard, floor plans, services. Auth: Bearer JWT, or set `apiKey` to send X-Auth-Token.',
        },
      ),
    ],
    variable: [
      { key: 'baseUrl', value: 'http://localhost:5004' },
      { key: 'username', value: '' },
      { key: 'password', value: '' },
      { key: 'apiKey', value: '' },
      { key: 'accessToken', value: '' },
      { key: 'refreshToken', value: '' },
      { key: 'userId', value: '1' },
      { key: 'createdUserId', value: '1' },
      { key: 'locationId', value: '1' },
      { key: 'locationTypeId', value: '1' },
      { key: 'assetTypeId', value: '1' },
      { key: 'attributeId', value: '1' },
      { key: 'assetId', value: '1' },
      { key: 'tagTypeId', value: '1' },
      { key: 'vendorId', value: '1' },
      { key: 'ruleId', value: '1' },
      { key: 'alertId', value: '1' },
      { key: 'handheldId', value: '1' },
      { key: 'unassignedTagId', value: '1' },
      { key: 'depRuleId', value: '1' },
      { key: 'depRunId', value: '1' },
      { key: 'zoneId', value: '1' },
      { key: 'readerId', value: '1' },
      { key: 'readerName', value: 'Dock-01' },
      { key: 'floorPlanId', value: 'floor-1' },
      { key: 'serviceId', value: '1' },
      { key: 'deviceName', value: 'Warehouse Handheld 3' },
      { key: 'rfid', value: 'E28000000000000000000001' },
      { key: 'since', value: '2026-01-01T00:00:00Z' },
      { key: 'forbiddenLocationId', value: '2' },
    ],
  };

  return collection;
}

const EXPECTED = [
  'POST /api/auth/login',
  'POST /api/auth/refresh-token',
  'POST /api/auth/logout',
  'GET /api/auth/me',
  'GET /api/auth/protected-sample',
  'POST /api/mobile/login',
  'GET /api/public/handheld-devices',
  'GET /api/site-branding',
  'PUT /api/site-branding',
  'GET /api/locations',
  'GET /api/locations/tree',
  'GET /api/locations/{{locationId}}',
  'POST /api/locations',
  'PUT /api/locations/{{locationId}}',
  'POST /api/locations/{{locationId}}/image',
  'DELETE /api/locations/{{locationId}}/image',
  'DELETE /api/locations/bulk',
  'DELETE /api/locations/{{locationId}}',
  'GET /api/location-types',
  'POST /api/location-types',
  'PUT /api/location-types/{{locationTypeId}}',
  'DELETE /api/location-types/bulk',
  'DELETE /api/location-types/{{locationTypeId}}',
  'GET /api/asset-types',
  'GET /api/asset-types/{{assetTypeId}}',
  'POST /api/asset-types',
  'PUT /api/asset-types/{{assetTypeId}}',
  'POST /api/asset-types/{{assetTypeId}}/image',
  'DELETE /api/asset-types/{{assetTypeId}}/image',
  'DELETE /api/asset-types/bulk',
  'DELETE /api/asset-types/{{assetTypeId}}',
  'GET /api/asset-types/{{assetTypeId}}/attributes',
  'POST /api/asset-types/{{assetTypeId}}/attributes',
  'PUT /api/asset-types/{{assetTypeId}}/attributes/{{attributeId}}',
  'DELETE /api/asset-types/{{assetTypeId}}/attributes/{{attributeId}}',
  'GET /api/attribute-list',
  'GET /api/assets',
  'GET /api/assets/dropdown',
  'GET /api/assets/{{assetId}}',
  'POST /api/assets',
  'PUT /api/assets/{{assetId}}',
  'GET /api/assets/{{assetId}}/attributes',
  'PUT /api/assets/{{assetId}}/attributes',
  'POST /api/assets/{{assetId}}/image',
  'DELETE /api/assets/{{assetId}}/image',
  'DELETE /api/assets/bulk',
  'DELETE /api/assets/{{assetId}}',
  'GET /api/movements',
  'GET /api/movements/asset/{{assetId}}',
  'GET /api/dashboard',
  'GET /api/dashboard/location/{{locationId}}',
  'PUT /api/dashboard/map-image',
  'DELETE /api/dashboard/map-image',
  'POST /api/rfid/scan',
  'GET /api/rfid/tags',
  'DELETE /api/rfid/tags/{{rfid}}',
  'DELETE /api/rfid/tags',
  'POST /api/import/locations/preview',
  'POST /api/import/locations/execute',
  'POST /api/import/asset-types/check',
  'POST /api/import/asset-types/smartfix',
  'POST /api/import/asset-types/preview',
  'POST /api/import/asset-types/execute',
  'POST /api/import/assets/check',
  'POST /api/import/assets/smartfix',
  'POST /api/import/assets/preview',
  'POST /api/import/assets/execute',
  'GET /api/users',
  'GET /api/users/{{userId}}',
  'POST /api/users',
  'PUT /api/users/{{createdUserId}}',
  'DELETE /api/users/bulk',
  'DELETE /api/users/{{createdUserId}}',
  'GET /api/rules',
  'GET /api/rules/{{ruleId}}',
  'POST /api/rules',
  'PUT /api/rules/{{ruleId}}',
  'DELETE /api/rules/bulk',
  'DELETE /api/rules/{{ruleId}}',
  'GET /api/alerts',
  'GET /api/alerts/unread-count',
  'PUT /api/alerts/{{alertId}}/read',
  'PUT /api/alerts/mark-read',
  'DELETE /api/alerts/bulk',
  'DELETE /api/alerts/{{alertId}}',
  'DELETE /api/alerts',
  'GET /api/reports/inventory-missing',
  'GET /api/reports/most-transacted',
  'GET /api/reports/unscanned-locations',
  'GET /api/reports/assets-by-type',
  'GET /api/reports/assets-by-location',
  'GET /api/reports/tagging-progress',
  'GET /api/reports/movement-trend',
  'GET /api/reports/status-breakdown',
  'GET /api/reports/missing-by-location',
  'GET /api/reports/most-active-users',
  'POST /api/reports/overall',
  'GET /api/audit-logs',
  'GET /api/audit-logs/count',
  'GET /api/tag-types',
  'POST /api/tag-types',
  'PUT /api/tag-types/{{tagTypeId}}',
  'DELETE /api/tag-types/bulk',
  'DELETE /api/tag-types/{{tagTypeId}}',
  'GET /api/tag-types/recommendations',
  'GET /api/tag-types/recommend/{{assetTypeId}}',
  'POST /api/tag-types/recommendations',
  'DELETE /api/tag-types/recommendations/{{assetTypeId}}',
  'GET /api/vendors',
  'GET /api/vendors/{{vendorId}}',
  'POST /api/vendors',
  'PUT /api/vendors/{{vendorId}}',
  'DELETE /api/vendors/bulk',
  'DELETE /api/vendors/{{vendorId}}',
  'GET /api/depreciation/rules',
  'POST /api/depreciation/rules',
  'PUT /api/depreciation/rules/{{depRuleId}}',
  'DELETE /api/depreciation/rules/{{depRuleId}}',
  'GET /api/depreciation/financials/{{assetId}}',
  'POST /api/depreciation/financials',
  'POST /api/depreciation/financials/bulk',
  'POST /api/depreciation/run-monthly',
  'GET /api/depreciation/history',
  'GET /api/depreciation/history/{{depRunId}}/entries',
  'GET /api/depreciation/audit',
  'POST /api/depreciation/calculate',
  'GET /api/handheld-devices',
  'GET /api/handheld-devices/mobile/attributes',
  'GET /api/handheld-devices/{{handheldId}}',
  'GET /api/handheld-devices/{{handheldId}}/attributes',
  'POST /api/handheld-devices',
  'PUT /api/handheld-devices/{{handheldId}}',
  'PUT /api/handheld-devices/{{handheldId}}/attributes',
  'POST /api/handheld-devices/{{handheldId}}/license',
  'DELETE /api/handheld-devices/{{handheldId}}/license',
  'DELETE /api/handheld-devices/{{handheldId}}',
  'GET /api/unassigned-tags',
  'GET /api/unassigned-tags/{{unassignedTagId}}',
  'POST /api/unassigned-tags/{{unassignedTagId}}/assign',
  'DELETE /api/unassigned-tags/{{unassignedTagId}}',
  'GET /api/site-license',
  'PUT /api/site-license',
  'GET /api/zones',
  'POST /api/zones',
  'PUT /api/zones/{{zoneId}}',
  'DELETE /api/zones/{{zoneId}}',
  'GET /api/readers',
  'GET /api/readers/{{readerId}}',
  'POST /api/readers',
  'PUT /api/readers/{{readerId}}',
  'DELETE /api/readers/{{readerId}}',
  'POST /api/readers/{{readerId}}/license',
  'DELETE /api/readers/{{readerId}}/license',
  'POST /api/tag-reads',
  'GET /api/tag-reads',
  'GET /api/tag-presence',
  'GET /api/reader-status',
  'POST /api/reader-status',
  'PUT /api/reader-status',
  'GET /api/rfid-dashboard',
  'GET /api/floor-layout',
  'PUT /api/floor-layout',
  'POST /api/floor-plans',
  'PUT /api/floor-plans/{{floorPlanId}}',
  'POST /api/floor-plans/{{floorPlanId}}/image',
  'DELETE /api/floor-plans/{{floorPlanId}}/image',
  'DELETE /api/floor-plans/{{floorPlanId}}',
  'GET /api/services',
  'PUT /api/services',
  'POST /api/services/{{serviceId}}/start',
  'POST /api/services/{{serviceId}}/stop',
  'DELETE /api/services/{{serviceId}}',
  'GET /api/mobile/asset-types',
  'GET /api/mobile/assets',
  'GET /api/mobile/assets/lookup',
  'GET /api/mobile/assets/{{assetId}}',
  'PATCH /api/mobile/assets/{{assetId}}',
  'POST /api/mobile/assets',
  'POST /api/mobile/assets/{{assetId}}/tag',
  'DELETE /api/mobile/assets/{{assetId}}/rfid',
  'POST /api/mobile/assets/{{assetId}}/image',
  'POST /api/mobile/assets/{{assetId}}/attachments',
  'POST /api/mobile/register',
  'POST /api/mobile/tags/scan',
  'POST /api/mobile/sync',
  'GET /api/public/locations',
  'GET /api/public/locations/list',
  'GET /api/public/locations/tree',
];

function normalizeKey(key) {
  return key
    .replace(/\{\{[^}]+\}\}/g, ':id')
    .replace(/\/\d+(?=\/|$)/g, '/:id');
}

function verify(collection) {
  const keys = collectRequests(collection.item).map(requestKey);
  const normalized = new Set(keys.map(normalizeKey));
  const missing = EXPECTED.filter((item) => !normalized.has(normalizeKey(item)));
  return { count: keys.length, missing, keys };
}

function main() {
  const collection = buildCollection();
  fs.writeFileSync(OUT_FILE, `${JSON.stringify(collection, null, 2)}\n`);
  const result = verify(collection);
  console.log(`Wrote ${OUT_FILE}`);
  console.log(`Requests: ${result.count}`);
  if (result.missing.length) {
    console.error('Missing endpoints:');
    for (const item of result.missing) console.error(`  ${item}`);
    process.exitCode = 1;
  } else {
    console.log('Coverage check passed.');
  }
}

if (require.main === module) main();

module.exports = { buildCollection, verify, OUT_FILE };
