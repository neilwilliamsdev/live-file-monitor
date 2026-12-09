// =====================================
// Commands: status, init, pull, diff
// =====================================

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { createIgnore } = require('./ignore');
const { hashLocalFiles, sha1File } = require('./localFiles');
const { classify, countByStatus, PULLABLE } = require('./classify');
const { loadState, saveState } = require('./state');
const gitTools = require('./git');
const { SshRemote } = require('../remote/ssh');
const { FolderRemote } = require('../remote/localFolder');

function makeRemote(site) {
    if (site.remote.type === 'folder') {
        return new FolderRemote();
    }
    if (site.remote.type === 'ssh') {
        return new SshRemote(site.remote);
    }
    throw new Error(`Unknown remote type "${site.remote.type}"`);
}

/** Connect once, run fn(remote), always disconnect */
async function withRemote(site, fn, remoteOverride) {
    const remote = remoteOverride || makeRemote(site);
    await remote.connect();
    try {
        return await fn(remote);
    } finally {
        await remote.end();
    }
}

async function scanTarget(site, target, remote, stateDir) {
    const isIgnored = createIgnore([...site.ignore, ...(target.ignore || [])]);
    const [live, local] = [
        await remote.hashFiles(target.remotePath, isIgnored),
        await hashLocalFiles(target.localPath, isIgnored)
    ];
    const state = loadState(site.name, target.name, stateDir);
    const results = classify({ base: state ? state.files : null, live, local });
    return { target, state, live, local, results };
}

// ---------- status

async function status(site, { stateDir, remote: remoteOverride } = {}) {
    return withRemote(site, async remote => {
        const scans = [];
        for (const target of site.targets) {
            scans.push(await scanTarget(site, target, remote, stateDir));
        }
        const out = scans.map(scan => ({ ...scan, counts: countByStatus(scan.results) }));
        out.fingerprint = remote.seenFingerprint || null; // server host key (SSH only)
        return out;
    }, remoteOverride);
}

// ---------- init: record live as it is now as the last-sync point

async function init(site, { stateDir, remote: remoteOverride } = {}) {
    return withRemote(site, async remote => {
        const out = [];
        for (const target of site.targets) {
            const isIgnored = createIgnore([...site.ignore, ...(target.ignore || [])]);
            const live = await remote.hashFiles(target.remotePath, isIgnored);
            const local = await hashLocalFiles(target.localPath, isIgnored);
            const file = saveState(site.name, target.name, live, stateDir);
            const differences = classify({ base: null, live, local }).filter(r => r.status !== 'in-sync');
            out.push({ target, file, liveFiles: live.size, differences });
        }
        return out;
    }, remoteOverride);
}

// ---------- pull: download live changes, record them, commit them

async function pull(site, { deletions = false, commit = true, dryRun = false, stateDir, remote: remoteOverride, now = new Date() } = {}) {
    return withRemote(site, async remote => {
        const out = [];

        for (const target of site.targets) {

            const scan = await scanTarget(site, target, remote, stateDir);
            if (!scan.state) {
                throw new Error(`No last-sync record for ${site.name} / ${target.name}. Run "init" first (after checking "status").`);
            }

            const toDownload = scan.results.filter(r => PULLABLE.has(r.status));
            const toDelete = deletions ? scan.results.filter(r => r.status === 'live-deleted') : [];
            const conflicts = scan.results.filter(r => r.status === 'conflict');
            const report = { target, downloaded: [], deleted: [], conflicts, skippedDeletions: [], commit: null, branch: null };

            report.skippedDeletions = deletions ? [] : scan.results.filter(r => r.status === 'live-deleted');

            if (dryRun) {
                report.downloaded = toDownload;
                report.deleted = toDelete;
                out.push(report);
                continue;
            }

            for (const r of toDownload) {
                const localFile = path.join(target.localPath, r.path);
                await remote.download(target.remotePath, r.path, localFile);
                const got = sha1File(localFile);
                if (got !== r.live) {
                    throw new Error(`Downloaded ${r.path} but its checksum doesn't match live (changed during the pull?). Run pull again.`);
                }
                report.downloaded.push(r);
            }

            for (const r of toDelete) {
                fs.rmSync(path.join(target.localPath, r.path), { force: true });
                report.deleted.push(r);
            }

            // New last-sync record: everything that now matches live; local-only work and
            // conflicts keep their old entry so they still show up next time
            const base = new Map(scan.state.files);
            for (const r of scan.results) {
                const pulled = PULLABLE.has(r.status) || r.status === 'same-change';
                if (pulled || r.status === 'in-sync') {
                    base.set(r.path, r.live);
                } else if (r.status === 'live-deleted' && deletions) {
                    base.delete(r.path);
                }
            }
            saveState(site.name, target.name, base, stateDir);

            const changedPaths = [...report.downloaded, ...report.deleted].map(r => r.path);
            if (commit && target.git && changedPaths.length && gitTools.isRepo(target.localPath)) {
                report.branch = gitTools.currentBranch(target.localPath);
                const stamp = now.toISOString().slice(0, 16).replace('T', ' ');
                const lines = [
                    ...report.downloaded.map(r => `${r.status === 'live-new' ? 'A' : 'M'} ${r.path}`),
                    ...report.deleted.map(r => `D ${r.path}`)
                ];
                const message = `Live edits pulled from ${site.project || site.name} (${stamp} UTC)\n\n` +
                    `Files changed on the live site (${target.remotePath}) since the last sync:\n` +
                    lines.join('\n') + '\n';
                report.commit = gitTools.commitPaths(target.localPath, changedPaths, message);
            }

            out.push(report);
        }
        return out;
    }, remoteOverride);
}

// ---------- diff: live copy vs local copy of one file

async function diff(site, relPath, { targetName, remote: remoteOverride } = {}) {
    const target = targetName ? site.targets.find(t => t.name === targetName) : site.targets[0];
    if (!target) {
        throw new Error(`No target "${targetName}"`);
    }
    return withRemote(site, async remote => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lfm-'));
        const liveCopy = path.join(tmpDir, 'live', relPath);
        await remote.download(target.remotePath, relPath, liveCopy);
        const localFile = path.join(target.localPath, relPath);
        const args = ['diff', '--no-index', '--color=always', '--', fs.existsSync(localFile) ? localFile : '/dev/null', liveCopy];
        try {
            return execFileSync('git', args, { encoding: 'utf8' }) || '(no differences)';
        } catch (error) {
            // git diff exits 1 when the files differ
            if (error.status === 1) {
                return error.stdout;
            }
            throw error;
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    }, remoteOverride);
}

module.exports = {
    status,
    init,
    pull,
    diff,
    scanTarget
};
