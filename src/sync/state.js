// =====================================
// Last-sync record: what live looked like at the last init/pull
// =====================================
//
// Stored in the tool's state/ folder (git-ignored), one file per site and target:
//   state/<site>/<target-slug>.json  { "syncedAt": "...", "files": { "relPath": "sha1" } }

const fs = require('fs');
const path = require('path');

const STATE_DIR = path.join(__dirname, '..', '..', 'state');

function slug(text) {
    return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function statePath(siteName, targetName, stateDir = STATE_DIR) {
    return path.join(stateDir, slug(siteName), `${slug(targetName)}.json`);
}

/** @returns {{ syncedAt: string, files: Map<string, string> } | null} */
function loadState(siteName, targetName, stateDir) {
    const file = statePath(siteName, targetName, stateDir);
    if (!fs.existsSync(file)) {
        return null;
    }
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { syncedAt: data.syncedAt, files: new Map(Object.entries(data.files || {})) };
}

function saveState(siteName, targetName, files, stateDir) {
    const file = statePath(siteName, targetName, stateDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const sorted = Object.fromEntries([...files.entries()].sort(([a], [b]) => a.localeCompare(b)));
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ syncedAt: new Date().toISOString(), files: sorted }, null, 2));
    fs.renameSync(tmp, file);
    return file;
}

module.exports = {
    loadState,
    saveState,
    statePath,
    STATE_DIR
};
