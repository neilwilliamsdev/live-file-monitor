// =====================================
// Ignore rules, applied the same way to local and live paths
// =====================================
//
// Rules (paths are relative to the target folder, with forward slashes):
//   "node_modules"        a name: matches that file or folder anywhere, and everything inside it
//   ".DS_Store"           same: any file of that name
//   "*.log"               a glob without a slash: matched against each path segment
//   "cache/"              trailing slash: a folder name anywhere
//   "assets/build"        contains a slash: a path from the target folder (and everything inside)
//   "assets/**/*.map"     contains a slash: a glob from the target folder

const picomatch = require('picomatch');

function createIgnore(rules = []) {

    const matchers = rules
        .filter(Boolean)
        .map(rule => String(rule).trim())
        .filter(Boolean)
        .map(rule => {

            const folderOnly = rule.endsWith('/');
            const clean = rule.replace(/^\/+|\/+$/g, '');

            if (!clean.includes('/')) {
                // Name or glob: test every segment of the path
                const isMatch = picomatch(clean, { dot: true });
                return relPath => {
                    const segments = relPath.split('/');
                    // A folder-only rule can't match the last segment (the file itself)
                    const candidates = folderOnly ? segments.slice(0, -1) : segments;
                    return candidates.some(segment => isMatch(segment));
                };
            }

            // Path or glob from the target folder: the path itself or anything inside it
            const isMatch = picomatch(clean, { dot: true });
            const isInside = picomatch(clean + '/**', { dot: true });
            return relPath => isMatch(relPath) || isInside(relPath);

        });

    return relPath => matchers.some(match => match(relPath));
}

module.exports = {
    createIgnore
};
