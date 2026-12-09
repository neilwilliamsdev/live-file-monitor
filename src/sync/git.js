// =====================================
// Git: commit pulled live files on the current branch
// =====================================

const { execFileSync } = require('child_process');

function git(cwd, args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function isRepo(cwd) {
    try {
        return git(cwd, ['rev-parse', '--is-inside-work-tree']) === 'true';
    } catch (error) {
        return false;
    }
}

function currentBranch(cwd) {
    return git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

/** Paths (relative to cwd) with uncommitted changes, staged or not */
function dirtyPaths(cwd, paths) {
    if (!paths.length) {
        return [];
    }
    const out = git(cwd, ['status', '--porcelain', '-z', '--', ...paths]);
    return out.split('\0').filter(Boolean).map(entry => entry.slice(3));
}

/**
 * Commit exactly these paths (added, changed or deleted) and nothing else that
 * happens to be staged.
 * @returns {string|null} new commit id, or null when there was nothing to commit
 */
function commitPaths(cwd, paths, message) {
    if (!paths.length) {
        return null;
    }
    git(cwd, ['add', '-A', '--', ...paths]);
    const staged = git(cwd, ['diff', '--cached', '--name-only', '--', ...paths]);
    if (!staged) {
        return null;
    }
    git(cwd, ['commit', '-q', '-m', message, '--', ...paths]);
    return git(cwd, ['rev-parse', '--short', 'HEAD']);
}

module.exports = {
    isRepo,
    currentBranch,
    dirtyPaths,
    commitPaths
};
