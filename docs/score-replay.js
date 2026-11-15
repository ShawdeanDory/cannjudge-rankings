export const isPass = row => ['Pass', 'Accepted'].includes(row?.status);
const cents = score => Math.round(score * 100);
const byScore = (a, b) => b.score - a.score || a.submittedAt - b.submittedAt || a.id.localeCompare(b.id);

export function createArchive() {
  return { firstAt: 0, latestAt: 0, problems: new Map() };
}

function remember(archive, pid, team, peak) {
  if (!archive.problems.has(pid)) archive.problems.set(pid, new Map());
  const teams = archive.problems.get(pid);
  const entries = teams.get(team) || [];
  const previous = entries.find(row => row.id === peak.id);
  if (previous && (previous.score > peak.score ||
    (previous.score === peak.score && previous.observedAt <= peak.observedAt))) {
    if (previous.rank == null && previous.score === peak.score && peak.rank != null) previous.rank = peak.rank;
    return;
  }
  const next = entries.filter(row => row.id !== peak.id);
  next.push(peak);
  teams.set(team, next.sort(byScore).slice(0, 2));
}

export function mergeArchive(archive, data) {
  if (!data?.firstAt || !data.latestAt) return;
  archive.firstAt = Math.min(archive.firstAt || data.firstAt, data.firstAt);
  archive.latestAt = Math.max(archive.latestAt, data.latestAt);
  for (const [pid, teams] of data.problems) {
    for (const [team, entries] of teams) {
      for (const [score, id, submittedAt, observedAt, rank] of entries) {
        remember(archive, pid, team, { score, id, submittedAt, observedAt, rank });
      }
    }
  }
}

export function encodeArchive(archive) {
  return {
    firstAt: archive.firstAt, latestAt: archive.latestAt,
    problems: [...archive.problems].map(([pid, teams]) => [pid,
      [...teams].map(([team, entries]) => [team,
        entries.map(p => [p.score, p.id, p.submittedAt, p.observedAt, p.rank])])]),
  };
}

export function currentRows(data, problem) {
  const result = new Map();
  for (const row of data.by_problem[problem.id].rows) {
    if (!result.has(row.team)) result.set(row.team, row);
  }
  return result;
}

export function completeSnapshot(data) {
  return data?.ready && data.total?.rows?.length && !data.total.error && data.problems?.length &&
    data.problems.every(p => data.by_problem?.[p.id]?.complete && !data.by_problem[p.id].error);
}

export function observeSnapshot(archive, data) {
  if (!completeSnapshot(data)) return;
  const observedAt = Math.floor(data.generated_at);
  if (!observedAt) return;
  archive.firstAt = Math.min(archive.firstAt || observedAt, observedAt);
  archive.latestAt = Math.max(archive.latestAt, observedAt);
  for (const problem of data.problems) {
    for (const [team, row] of currentRows(data, problem)) {
      const submittedAt = Date.parse(row.time);
      if (isPass(row) && row.sid && Number.isFinite(submittedAt) && Number.isFinite(row.score)) {
        remember(archive, problem.id, team, { score: cents(row.score), id: row.sid, submittedAt, observedAt, rank: row.rank });
      }
    }
  }
}

export function problemPeaks(data, archive) {
  const result = new Map();
  for (const problem of data.problems || []) {
    let highest;
    for (const [team, entries] of archive.problems.get(problem.id) || []) {
      const peak = entries[0];
      if (peak && (!highest || peak.score > highest.score)) highest = { team, score: peak.score };
    }
    if (highest) result.set(problem.id, highest);
  }
  return result;
}

export function problemTiers(rows) {
  const tiers = new Map();
  let tier = 0;
  let tierStart = 0;
  let previousScore = 0;
  for (const row of rows) {
    if (row.rank > 70 || !isPass(row)) continue;
    const score = cents(row.score);
    if (!tier || previousScore - score > 100 || (previousScore > score && tierStart - score > 300)) {
      tier++;
      tierStart = score;
    }
    tiers.set(row, tier);
    previousScore = score;
  }
  return tiers;
}

export function currentContribution(problem, row) {
  const weight = Number(problem.difficulty);
  if (![1, 2, 3].includes(weight)) return null;
  if (!isPass(row)) return { points: 0, bonus: 0 };
  if (!Number.isFinite(row.score) || row.score < 0) return null;
  const base = cents(row.score);
  const bonus = row.rank === 1 && base > 0 ? weight * 1000 : 0;
  return { points: base * weight + bonus, bonus };
}

export function replayScores(data, archive, selectedTeam) {
  if (!completeSnapshot(data) || !data.problems.every(p => [1, 2, 3].includes(Number(p.difficulty)))) return null;
  const asOf = Math.floor(data.generated_at);
  const teams = new Map(data.total.rows.map(row => [row.team, {
    ...row, replay: 0, replayPass: 0, drops: [],
  }]));
  let ambiguousLeaders = 0;
  for (const problem of data.problems) {
    const weight = Number(problem.difficulty);
    const current = currentRows(data, problem);
    const historical = archive.problems.get(problem.id);
    const candidates = [];
    for (const row of teams.values()) {
      const latest = current.get(row.team);
      const base = isPass(latest) ? cents(latest.score) : 0;
      const peaks = (historical?.get(row.team) || []).filter(peak => peak.observedAt <= asOf);
      const earlier = peaks.find(peak => latest?.sid && peak.id !== latest.sid &&
        peak.submittedAt < Date.parse(latest.time) && peak.score - base >= 500);
      if (earlier) row.drops.push({ problem, earlier, latest, base });
      const restore = peaks[0]?.score > base ? peaks[0] : null;
      if (isPass(latest) || restore) {
        const score = restore?.score ?? base;
        row.replay += weight * score;
        row.replayPass++;
        candidates.push({ row, score, restored: Boolean(restore), currentWinner: latest?.rank === 1 && !restore,
          submittedAt: restore?.submittedAt ?? (Date.parse(latest?.time) || Infinity) });
      }
    }
    candidates.sort((a, b) => b.score - a.score || Number(b.currentWinner) - Number(a.currentWinner)
      || a.submittedAt - b.submittedAt || a.row.rank - b.row.rank);
    const leader = candidates[0];
    if (leader) {
      leader.row.replay += weight * 1000;
      if (candidates[1]?.score === leader.score &&
        (!leader.currentWinner || candidates.some(row => row.score === leader.score && row.restored))) ambiguousLeaders++;
    }
  }
  const ranked = [...teams.values()].sort((a, b) => b.replay - a.replay ||
    b.replayPass - a.replayPass || a.subs - b.subs || a.rank - b.rank);
  const selected = teams.get(selectedTeam);
  ranked.forEach((row, index) => {
    row.replayRank = index + 1;
  });
  return { ranked, selected, ambiguousLeaders };
}
