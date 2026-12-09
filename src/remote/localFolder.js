// =====================================
// "Live" as a local folder: same interface as SshRemote
// =====================================
//
// Used by the tests, and handy for a dry run against a downloaded copy of a site
// ("remote": { "type": "folder" } in a site file).

const fs = require('fs');
const path = require('path');
const { hashLocalFiles } = require('../sync/localFiles');

class FolderRemote {

    async connect() {
        return this;
    }

    async hashFiles(remoteDir, isIgnored) {
        return hashLocalFiles(remoteDir, isIgnored);
    }

    async download(remoteDir, relPath, localFile) {
        fs.mkdirSync(path.dirname(localFile), { recursive: true });
        fs.copyFileSync(path.join(remoteDir, relPath), localFile);
    }

    async end() {}
}

module.exports = {
    FolderRemote
};
