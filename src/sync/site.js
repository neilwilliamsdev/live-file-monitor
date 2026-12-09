// =====================================
// Site files: sites/<name>.json (committed, no secrets) + the tool's .env (secrets)
// =====================================
//
// {
//   "project": "Porcelain Tiles TV",
//   "localRoot": "/Users/neilwilliams/Herd/pt-tv",
//   "remote": { "type": "ssh", "env": "TV" },      // reads TV_SSH_HOST, TV_SSH_USER, TV_SSH_KEY, ...
//   "remoteRoot": "/home/account/tv.example.co.uk", // or TV_REMOTE_ROOT in .env
//   "ignore": [".git", ".DS_Store", "node_modules"],
//   "targets": [
//     { "name": "Theme", "path": "wp-content/themes/porcelain-tiles-2026", "git": true }
//   ]
// }
//
// A target can set "localPath" / "remotePath" (absolute) instead of "path".

const fs = require('fs');
const path = require('path');

const TOOL_ROOT = path.join(__dirname, '..', '..');
const SITES_DIR = path.join(TOOL_ROOT, 'sites');

function listSites() {
    if (!fs.existsSync(SITES_DIR)) {
        return [];
    }
    return fs.readdirSync(SITES_DIR)
        .filter(file => file.endsWith('.json') && !file.endsWith('.example.json'))
        .map(file => file.replace(/\.json$/, ''));
}

function loadSite(name) {

    require('dotenv').config({ path: path.join(TOOL_ROOT, '.env'), quiet: true });

    const file = path.join(SITES_DIR, `${name}.json`);
    if (!fs.existsSync(file)) {
        const known = listSites();
        throw new Error(`No site called "${name}" (sites/${name}.json).${known.length ? ' Known sites: ' + known.join(', ') : ''}`);
    }

    const site = JSON.parse(fs.readFileSync(file, 'utf8'));
    site.name = name;
    return resolveSite(site, process.env);
}

/** Fill in env values and absolute paths. Exported for tests. */
function resolveSite(site, env) {

    const remote = { type: 'ssh', ...(site.remote || {}) };
    const prefix = remote.env ? `${remote.env}_` : '';
    const e = key => env[prefix + key] || undefined;

    if (remote.type === 'ssh') {
        remote.host = remote.host || e('SSH_HOST');
        remote.port = remote.port || e('SSH_PORT') || 22;
        remote.username = remote.username || e('SSH_USER');
        remote.privateKeyPath = remote.privateKeyPath || e('SSH_KEY');
        remote.passphrase = e('SSH_PASSPHRASE');
        remote.password = e('SSH_PASSWORD');
        remote.fingerprint = remote.fingerprint || e('SSH_FINGERPRINT');
    }

    const remoteRoot = e('REMOTE_ROOT') || site.remoteRoot || '';

    const targets = (site.targets || []).map(target => {
        const localPath = target.localPath || path.join(site.localRoot || '', target.path || '');
        const remotePath = target.remotePath || (remoteRoot ? path.posix.join(remoteRoot, target.path || '') : '');
        if (!remotePath) {
            throw new Error(`Target "${target.name}": no remote path. Set "remoteRoot" in the site file or ${prefix}REMOTE_ROOT in .env.`);
        }
        return { git: false, ...target, localPath, remotePath };
    });

    if (!targets.length) {
        throw new Error(`Site "${site.name}" has no targets`);
    }

    return { ...site, remote, remoteRoot, targets, ignore: site.ignore || [] };
}

module.exports = {
    loadSite,
    resolveSite,
    listSites
};
