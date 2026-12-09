// =====================================
// Local files: checksum of every file in the target folder
// =====================================

const fg = require('fast-glob');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha1File(fullPath) {
    return crypto.createHash('sha1').update(fs.readFileSync(fullPath)).digest('hex');
}

/**
 * @param {string} directory Absolute path of the local target folder
 * @param {(relPath: string) => boolean} isIgnored
 * @returns {Promise<Map<string, string>>} relative path => sha1
 */
async function hashLocalFiles(directory, isIgnored) {

    if (!fs.existsSync(directory)) {
        throw new Error(`Local folder not found: ${directory}`);
    }

    const files = await fg('**/*', {
        cwd: directory,
        onlyFiles: true,
        dot: true,
        followSymbolicLinks: false
    });

    const hashes = new Map();

    for (const relPath of files.sort()) {
        if (isIgnored(relPath)) {
            continue;
        }
        hashes.set(relPath, sha1File(path.join(directory, relPath)));
    }

    return hashes;
}

module.exports = {
    hashLocalFiles,
    sha1File
};
