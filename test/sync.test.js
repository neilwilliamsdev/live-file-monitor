// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { createIgnore } = require('../src/sync/ignore');
const { classify } = require('../src/sync/classify');
const { resolveSite } = require('../src/sync/site');
const { status, init, pull } = require('../src/sync/run');
const { FolderRemote } = require('../src/remote/localFolder');

// ---------- helpers

function tmp(name) {
    return fs.mkdtempSync(path.join(os.tmpdir(), `lfm-test-${name}-`));
}
function write(dir, rel, content) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
}
function read(dir, rel) {
    return fs.readFileSync(path.join(dir, rel), 'utf8');
}
function git(cwd, ...args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}
function statuses(results) {
    return Object.fromEntries(results.filter(r => r.status !== 'in-sync').map(r => [r.path, r.status]));
}

/** A site whose "live" is a local folder, and whose local side is a git repo */
function makeSite() {
    const root = tmp('site');
    const live = path.join(root, 'live');
    const local = path.join(root, 'local');
    const stateDir = path.join(root, 'state');
    const files = { 'style.css': 'body{}', 'functions.php': '<?php // v1', 'css/a.css': 'a{}', 'old.php': 'old' };
    for (const [rel, content] of Object.entries(files)) {
        write(live, rel, content);
        write(local, rel, content);
    }
    write(local, '.DS_Store', 'junk');
    git(local, 'init', '-q', '-b', 'feature/x');
    git(local, 'config', 'user.email', 'test@example.com');
    git(local, 'config', 'user.name', 'Test');
    git(local, 'add', '-A');
    git(local, 'commit', '-q', '-m', 'start');
    const site = resolveSite({
        name: 'testsite',
        project: 'Test Site',
        remote: { type: 'folder' },
        ignore: ['.git', '.DS_Store'],
        targets: [{ name: 'Theme', localPath: local, remotePath: live, git: true }]
    }, {});
    return { site, live, local, stateDir, opts: { stateDir, remote: new FolderRemote() } };
}

// ---------- ignore

test('ignore rules match names anywhere, globs per segment, paths from the root', () => {
    const ig = createIgnore(['.git', '.DS_Store', '*.log', 'cache/', 'assets/build', '* copy.*']);
    assert.ok(ig('.git/HEAD'));
    assert.ok(ig('js/.DS_Store'));
    assert.ok(ig('logs/debug.log'));
    assert.ok(ig('wp/cache/file.txt'));
    assert.ok(!ig('cache'), 'folder-only rule does not match a file called cache');
    assert.ok(ig('assets/build/app.js'));
    assert.ok(!ig('src/assets/build/app.js'), 'path rule is anchored to the target folder');
    assert.ok(ig('style copy.css'));
    assert.ok(!ig('style.css'));
    assert.ok(!ig('.gitignore'), '".git" does not match ".gitignore"');
});

// ---------- classify

test('classify: three-way statuses', () => {
    const m = obj => new Map(Object.entries(obj));
    const base = m({ same: 'a', live: 'a', local: 'a', both: 'a', bothSame: 'a', liveDel: 'a', localDel: 'a' });
    const live = m({ same: 'a', live: 'b', local: 'a', both: 'b', bothSame: 'c', localDel: 'a', newLive: 'n' });
    const local = m({ same: 'a', live: 'a', local: 'b', both: 'x', bothSame: 'c', liveDel: 'a', newLocal: 'n' });
    assert.deepStrictEqual(statuses(classify({ base, live, local })), {
        live: 'live-changed', local: 'local-changed', both: 'conflict', bothSame: 'same-change',
        liveDel: 'live-deleted', localDel: 'local-deleted', newLive: 'live-new', newLocal: 'local-new'
    });
});

test('classify: without a last-sync record', () => {
    const m = obj => new Map(Object.entries(obj));
    assert.deepStrictEqual(statuses(classify({ base: null, live: m({ a: '1', b: '1', c: '1' }), local: m({ a: '1', b: '2', d: '1' }) })),
        { b: 'differs', c: 'live-only', d: 'local-only' });
});

// ---------- site config

test('resolveSite reads prefixed env values and builds paths', () => {
    const site = resolveSite({ name: 'tv', localRoot: '/l', remote: { type: 'ssh', env: 'TV' }, targets: [{ name: 'Theme', path: 'wp-content/themes/t' }] },
        { TV_SSH_HOST: 'h', TV_SSH_USER: 'u', TV_SSH_KEY: '~/.ssh/k', TV_REMOTE_ROOT: '/home/a/site' });
    assert.strictEqual(site.remote.host, 'h');
    assert.strictEqual(site.remote.privateKeyPath, '~/.ssh/k');
    assert.strictEqual(site.targets[0].localPath, '/l/wp-content/themes/t');
    assert.strictEqual(site.targets[0].remotePath, '/home/a/site/wp-content/themes/t');
});

test('resolveSite refuses a target with no remote path', () => {
    assert.throws(() => resolveSite({ name: 'x', remote: { type: 'ssh', env: 'X' }, targets: [{ name: 'T', path: 'p' }] }, {}), /no remote path/);
});

// ---------- end to end

test('pull refuses to run before init', async () => {
    const { site, opts } = makeSite();
    await assert.rejects(pull(site, opts), /Run "init" first/);
});

test('init, live edits, status, pull and commit on the current branch', async () => {
    const { site, live, local, opts } = makeSite();

    const [first] = await init(site, opts);
    assert.strictEqual(first.liveFiles, 4);
    assert.strictEqual(first.differences.length, 0);

    // Colleague edits live; you edit locally
    write(live, 'style.css', 'body{color:red}');        // live-changed
    write(live, 'css/new.css', 'n{}');                   // live-new
    fs.rmSync(path.join(live, 'old.php'));               // live-deleted
    write(live, 'functions.php', '<?php // live v2');    // conflict...
    write(local, 'functions.php', '<?php // local v2');  // ...with this
    write(local, 'css/a.css', 'a{color:blue}');          // local-changed

    // Something unrelated already staged must not end up in the pull commit
    write(local, 'notes.txt', 'mine');
    git(local, 'add', 'notes.txt');

    const [scan] = await status(site, opts);
    assert.deepStrictEqual(statuses(scan.results), {
        'style.css': 'live-changed', 'css/new.css': 'live-new', 'old.php': 'live-deleted',
        'functions.php': 'conflict', 'css/a.css': 'local-changed', 'notes.txt': 'local-new'
    });

    // Dry run changes nothing
    const [dry] = await pull(site, { ...opts, dryRun: true });
    assert.deepStrictEqual(dry.downloaded.map(r => r.path).sort(), ['css/new.css', 'style.css']);
    assert.strictEqual(read(local, 'style.css'), 'body{}');

    const [report] = await pull(site, opts);
    assert.deepStrictEqual(report.downloaded.map(r => r.path).sort(), ['css/new.css', 'style.css']);
    assert.deepStrictEqual(report.conflicts.map(r => r.path), ['functions.php']);
    assert.deepStrictEqual(report.skippedDeletions.map(r => r.path), ['old.php']);
    assert.strictEqual(report.branch, 'feature/x');
    assert.ok(report.commit);

    // Files: live changes in, conflict and local work untouched, deletion kept
    assert.strictEqual(read(local, 'style.css'), 'body{color:red}');
    assert.strictEqual(read(local, 'css/new.css'), 'n{}');
    assert.strictEqual(read(local, 'functions.php'), '<?php // local v2');
    assert.strictEqual(read(local, 'css/a.css'), 'a{color:blue}');
    assert.ok(fs.existsSync(path.join(local, 'old.php')));

    // Commit: exactly the pulled files, on the current branch
    const committed = git(local, 'show', '--name-status', '--format=%s', 'HEAD').split('\n').filter(Boolean);
    assert.match(committed[0], /^Live edits pulled from Test Site/);
    assert.deepStrictEqual(committed.slice(1).sort(), ['A\tcss/new.css', 'M\tstyle.css']);
    assert.strictEqual(git(local, 'diff', '--cached', '--name-only'), 'notes.txt', 'unrelated staged file left staged');

    // Next status: only the conflict, the deletion and local work remain
    const [after] = await status(site, opts);
    assert.deepStrictEqual(statuses(after.results), {
        'functions.php': 'conflict', 'old.php': 'live-deleted', 'css/a.css': 'local-changed', 'notes.txt': 'local-new'
    });
});

test('pull --deletions removes files deleted on live and commits the deletion', async () => {
    const { site, live, local, opts } = makeSite();
    await init(site, opts);
    fs.rmSync(path.join(live, 'old.php'));
    const [report] = await pull(site, { ...opts, deletions: true });
    assert.deepStrictEqual(report.deleted.map(r => r.path), ['old.php']);
    assert.ok(!fs.existsSync(path.join(local, 'old.php')));
    assert.match(git(local, 'show', '--name-status', '--format=', 'HEAD'), /^D\told\.php$/);
    const [after] = await status(site, opts);
    assert.deepStrictEqual(statuses(after.results), {});
});

test('same change on both sides is recorded without a commit', async () => {
    const { site, live, local, opts } = makeSite();
    await init(site, opts);
    write(live, 'style.css', 'same');
    write(local, 'style.css', 'same');
    const [scan] = await status(site, opts);
    assert.deepStrictEqual(statuses(scan.results), { 'style.css': 'same-change' });
    const [report] = await pull(site, opts);
    assert.strictEqual(report.commit, null);
    const [after] = await status(site, opts);
    assert.deepStrictEqual(statuses(after.results), {});
});

test('--no-commit downloads and records but leaves git alone', async () => {
    const { site, live, local, opts } = makeSite();
    await init(site, opts);
    write(live, 'style.css', 'v2');
    const head = git(local, 'rev-parse', 'HEAD');
    const [report] = await pull(site, { ...opts, commit: false });
    assert.strictEqual(report.commit, null);
    assert.strictEqual(git(local, 'rev-parse', 'HEAD'), head);
    assert.strictEqual(read(local, 'style.css'), 'v2');
});
