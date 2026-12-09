// =====================================
// Three-way comparison: last sync, live, local
// =====================================
//
// Each map is relative path => sha1. "base" is what live looked like at the last
// sync (null when there is no record yet).
//
// Statuses
//   in-sync        live and local match (and nothing to record)
//   live-changed   changed on live since the last sync, unchanged locally   -> pull
//   live-new       added on live since the last sync                         -> pull
//   live-deleted   deleted on live, unchanged locally                        -> pull --deletions
//   local-changed  changed locally since the last sync (not deployed yet)
//   local-new      added locally (not deployed yet)
//   local-deleted  deleted locally, still on live
//   same-change    both changed in the same way                              -> recorded on pull
//   conflict       changed on live AND locally, differently                  -> resolve by hand
// Without a last-sync record:
//   differs, live-only, local-only

const PULLABLE = new Set(['live-changed', 'live-new']);

function classify({ base, live, local }) {

    const paths = new Set([...live.keys(), ...local.keys(), ...(base ? base.keys() : [])]);
    const results = [];

    for (const relPath of [...paths].sort()) {

        const b = base ? base.get(relPath) : undefined;
        const l = live.get(relPath);
        const w = local.get(relPath);
        let status;

        if (!base) {
            if (l && w) {
                status = l === w ? 'in-sync' : 'differs';
            } else {
                status = l ? 'live-only' : 'local-only';
            }
        } else {
            const liveChanged = l !== b;
            const localChanged = w !== b;

            if (!liveChanged && !localChanged) {
                status = 'in-sync';
            } else if (liveChanged && !localChanged) {
                status = l ? (b ? 'live-changed' : 'live-new') : 'live-deleted';
            } else if (!liveChanged && localChanged) {
                status = w ? (b ? 'local-changed' : 'local-new') : 'local-deleted';
            } else {
                status = l === w ? 'same-change' : 'conflict';
            }
        }

        results.push({ path: relPath, status, base: b, live: l, local: w });
    }

    return results;
}

function countByStatus(results) {
    const counts = {};
    for (const r of results) {
        counts[r.status] = (counts[r.status] || 0) + 1;
    }
    return counts;
}

module.exports = {
    classify,
    countByStatus,
    PULLABLE
};
