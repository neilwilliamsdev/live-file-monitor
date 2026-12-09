#!/usr/bin/env node
// =====================================
// lfm: keep local theme repos in step with files edited on the live site
// =====================================

const chalk = require('chalk');
const { loadSite, listSites } = require('../src/sync/site');
const { status, init, pull, diff } = require('../src/sync/run');

const HELP = `
Usage: lfm <command> <site> [options]

Commands
  status <site>             What changed on live and locally since the last sync
  init <site>               Record live as it is now as the last-sync point
                            (do this right after deploying, when live = local)
  pull <site>               Download live changes and commit them on the current branch
      --dry-run             Show what would be pulled, change nothing
      --deletions           Also delete local files that were deleted on live
      --no-commit           Download and record, but don't commit
  diff <site> <path>        Show live vs local for one file (path inside the target)
      --target <name>       Which target, when a site has more than one
  sites                     List configured sites

Options
  --check                   (status) exit with code 2 when live has changes to pull
  --json                    (status) machine-readable output

Live is only ever read: the tool runs find + sha1sum over SSH and downloads files.
`;

const LABELS = {
    'live-changed': ['Changed on live', chalk.yellow, 'pull'],
    'live-new': ['New on live', chalk.yellow, 'pull'],
    'live-deleted': ['Deleted on live', chalk.yellow, 'pull --deletions'],
    'conflict': ['Changed on live AND locally', chalk.red.bold, 'resolve by hand (lfm diff)'],
    'same-change': ['Same change on both', chalk.green, 'recorded on next pull'],
    'local-changed': ['Changed locally, not on live yet', chalk.cyan, 'deploy when ready'],
    'local-new': ['New locally, not on live yet', chalk.cyan, 'deploy when ready'],
    'local-deleted': ['Deleted locally, still on live', chalk.cyan, 'deploy when ready'],
    'differs': ['Different on live and local', chalk.magenta, 'no last-sync record yet'],
    'live-only': ['Only on live', chalk.magenta, 'no last-sync record yet'],
    'local-only': ['Only local', chalk.magenta, 'no last-sync record yet']
};
const ORDER = Object.keys(LABELS);

function parseArgs(argv) {
    const args = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--target') {
            args.target = argv[++i];
        } else if (a.startsWith('--')) {
            args[a.slice(2)] = true;
        } else {
            args._.push(a);
        }
    }
    return args;
}

function printStatus(site, scans) {
    console.log(chalk.bold(`\n${site.project || site.name}`));
    let toPull = 0;

    for (const scan of scans) {
        const { target, state, live, local, results } = scan;
        console.log(`\n${chalk.bold(target.name)}  ${chalk.dim(target.remotePath)}`);
        console.log(chalk.dim(`  live ${live.size} files · local ${local.size} files · last sync ${state ? state.syncedAt.replace('T', ' ').slice(0, 16) + ' UTC' : 'never (run init)'}`));

        const groups = {};
        for (const r of results) {
            if (r.status !== 'in-sync') {
                (groups[r.status] = groups[r.status] || []).push(r.path);
            }
        }

        if (!Object.keys(groups).length) {
            console.log(chalk.green('  ✓ In sync'));
            continue;
        }

        for (const key of ORDER.filter(k => groups[k])) {
            const [label, colour, action] = LABELS[key];
            console.log(`\n  ${colour(`${label} (${groups[key].length})`)}  ${chalk.dim('→ ' + action)}`);
            for (const p of groups[key]) {
                console.log(`    ${p}`);
            }
            if (key === 'live-changed' || key === 'live-new') {
                toPull += groups[key].length;
            }
        }
    }
    console.log('');
    return toPull;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const [command, siteName, filePath] = args._;

    if (!command || args.help || command === 'help') {
        console.log(HELP);
        return;
    }
    if (command === 'sites') {
        console.log(listSites().join('\n') || 'No sites configured (see sites/*.example.json)');
        return;
    }
    if (!siteName) {
        throw new Error(`Which site? ${HELP}`);
    }

    const site = loadSite(siteName);

    if (command === 'status') {
        const scans = await status(site);
        if (args.json) {
            console.log(JSON.stringify(scans.map(s => ({ target: s.target.name, lastSync: s.state && s.state.syncedAt, counts: s.counts, files: s.results.filter(r => r.status !== 'in-sync') })), null, 2));
            return;
        }
        const toPull = printStatus(site, scans);
        if (site.remote.type === 'ssh' && !site.remote.fingerprint && scans.fingerprint) {
            console.log(chalk.yellow(`Host key not pinned. If this is the right server, add to .env:\n  ${(site.remote.env ? site.remote.env + '_' : '')}SSH_FINGERPRINT=${scans.fingerprint}\n`));
        }
        if (args.check && toPull) {
            process.exitCode = 2;
        }
        return;
    }

    if (command === 'init') {
        for (const r of await init(site)) {
            console.log(`${chalk.bold(r.target.name)}: recorded ${r.liveFiles} live files as the last-sync point`);
            if (r.differences.length) {
                console.log(chalk.yellow(`  Note: ${r.differences.length} files differ between live and local right now. They will show as local changes:`));
                r.differences.slice(0, 30).forEach(d => console.log(`    ${d.status.padEnd(10)} ${d.path}`));
                if (r.differences.length > 30) {
                    console.log(`    … and ${r.differences.length - 30} more`);
                }
            }
        }
        return;
    }

    if (command === 'pull') {
        const reports = await pull(site, { deletions: !!args.deletions, commit: !args['no-commit'], dryRun: !!args['dry-run'] });
        for (const r of reports) {
            console.log(`\n${chalk.bold(r.target.name)}${args['dry-run'] ? chalk.dim(' (dry run)') : ''}`);
            if (!r.downloaded.length && !r.deleted.length) {
                console.log('  Nothing to pull from live');
            }
            r.downloaded.forEach(d => console.log(`  ${chalk.yellow(d.status === 'live-new' ? 'A' : 'M')} ${d.path}`));
            r.deleted.forEach(d => console.log(`  ${chalk.yellow('D')} ${d.path}`));
            if (r.skippedDeletions.length) {
                console.log(chalk.dim(`  ${r.skippedDeletions.length} deleted on live, kept locally (use --deletions): ${r.skippedDeletions.map(d => d.path).join(', ')}`));
            }
            if (r.conflicts.length) {
                console.log(chalk.red.bold(`  ${r.conflicts.length} changed on live AND locally, not pulled:`));
                r.conflicts.forEach(c => console.log(`    ${c.path}   ${chalk.dim(`lfm diff ${site.name} ${c.path}`)}`));
            }
            if (r.commit) {
                console.log(chalk.green(`  Committed ${r.commit} on ${r.branch}`) + chalk.dim('  (not pushed)'));
            } else if (!args['dry-run'] && (r.downloaded.length || r.deleted.length) && r.target.git) {
                console.log(chalk.dim('  Not committed'));
            }
        }
        console.log('');
        return;
    }

    if (command === 'diff') {
        if (!filePath) {
            throw new Error('Usage: lfm diff <site> <path>');
        }
        console.log(await diff(site, filePath, { targetName: args.target }));
        return;
    }

    throw new Error(`Unknown command "${command}". ${HELP}`);
}

main().catch(error => {
    console.error(chalk.red(error.message));
    process.exitCode = 1;
});
