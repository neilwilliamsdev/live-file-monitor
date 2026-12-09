// =====================================
// Live server over SSH: checksums by one shell command, downloads by SFTP
// =====================================
//
// Read-only on the server: it runs `find` + `sha1sum` and downloads files.
// It never uploads, renames or deletes anything there.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('ssh2');

function shellQuote(text) {
    return `'${String(text).replace(/'/g, `'\\''`)}'`;
}

class SshRemote {

    /**
     * @param {object} options host, port, username, privateKeyPath, passphrase, password, fingerprint
     */
    constructor(options) {
        this.options = options;
        this.client = null;
        this.sftpSession = null;
        this.seenFingerprint = null;
    }

    async connect() {

        const o = this.options;
        if (!o.host || !o.username) {
            throw new Error('SSH host and user are not set (see .env.example)');
        }

        const config = {
            host: o.host,
            port: Number(o.port || 22),
            username: o.username,
            readyTimeout: 30000,
            // Host key check: compare against the expected SHA256 fingerprint when one is set
            hostHash: 'sha256',
            hostVerifier: hashHex => {
                const fp = 'SHA256:' + Buffer.from(hashHex, 'hex').toString('base64').replace(/=+$/, '');
                this.seenFingerprint = fp;
                return !o.fingerprint || o.fingerprint === fp;
            }
        };

        if (o.privateKeyPath) {
            const keyPath = o.privateKeyPath.replace(/^~(?=\/)/, process.env.HOME);
            config.privateKey = fs.readFileSync(keyPath);
            if (o.passphrase) {
                config.passphrase = o.passphrase;
            }
        } else if (o.password) {
            config.password = o.password;
        } else if (process.env.SSH_AUTH_SOCK) {
            config.agent = process.env.SSH_AUTH_SOCK;
        } else {
            throw new Error('No SSH key, password or agent configured (see .env.example)');
        }

        this.client = new Client();

        await new Promise((resolve, reject) => {
            this.client
                .on('ready', resolve)
                .on('error', error => {
                    if (o.fingerprint && this.seenFingerprint && this.seenFingerprint !== o.fingerprint) {
                        reject(new Error(`Host key mismatch: expected ${o.fingerprint}, server sent ${this.seenFingerprint}. Not connecting.`));
                    } else {
                        reject(error);
                    }
                })
                .connect(config);
        });

        return this;
    }

    exec(command) {
        return new Promise((resolve, reject) => {
            this.client.exec(command, (error, stream) => {
                if (error) {
                    return reject(error);
                }
                let stdout = '';
                let stderr = '';
                stream
                    .on('close', code => resolve({ code, stdout, stderr }))
                    .on('data', chunk => { stdout += chunk; })
                    .stderr.on('data', chunk => { stderr += chunk; });
            });
        });
    }

    sftp() {
        if (this.sftpSession) {
            return Promise.resolve(this.sftpSession);
        }
        return new Promise((resolve, reject) => {
            this.client.sftp((error, session) => {
                if (error) {
                    return reject(error);
                }
                this.sftpSession = session;
                resolve(session);
            });
        });
    }

    /**
     * @param {string} remoteDir Absolute path of the target folder on the server
     * @param {(relPath: string) => boolean} isIgnored
     * @returns {Promise<Map<string, string>>} relative path => sha1
     */
    async hashFiles(remoteDir, isIgnored) {

        const dir = shellQuote(remoteDir);
        // sha1sum (Linux) or shasum -a 1 (BSD/macOS); NUL-separated so odd names survive
        const command = `cd ${dir} && { if command -v sha1sum >/dev/null 2>&1; then H='sha1sum'; else H='shasum -a 1'; fi; find . -type f -print0 | xargs -0 -r $H; }`;
        const { code, stdout, stderr } = await this.exec(command);

        if (code !== 0) {
            throw new Error(`Listing ${remoteDir} on the server failed (exit ${code}): ${stderr.trim() || 'no error output'}`);
        }

        const hashes = new Map();
        for (const line of stdout.split('\n')) {
            // "<40 hex>  ./path"  (sha1sum prefixes a backslash when the name needs escaping)
            const match = line.match(/^\\?([0-9a-f]{40}) [ *]\.\/(.+)$/);
            if (!match) {
                continue;
            }
            const relPath = match[2];
            if (!isIgnored(relPath)) {
                hashes.set(relPath, match[1]);
            }
        }
        return hashes;
    }

    /** Download one file into place (via a temp file, so a failed copy leaves no half file) */
    async download(remoteDir, relPath, localFile) {
        const session = await this.sftp();
        fs.mkdirSync(path.dirname(localFile), { recursive: true });
        const tmp = `${localFile}.lfm-${crypto.randomBytes(4).toString('hex')}`;
        await new Promise((resolve, reject) => {
            session.fastGet(`${remoteDir.replace(/\/+$/, '')}/${relPath}`, tmp, error => (error ? reject(error) : resolve()));
        });
        fs.renameSync(tmp, localFile);
    }

    async end() {
        if (this.client) {
            this.client.end();
        }
    }
}

module.exports = {
    SshRemote,
    shellQuote
};
