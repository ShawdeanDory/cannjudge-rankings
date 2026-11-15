import assert from 'node:assert/strict';
import test from 'node:test';
import { createArchive, currentContribution, encodeArchive, mergeArchive, observeSnapshot, problemTiers, replayScores } from '../../docs/score-replay.js';

const hard = { id: 'hard', title: 'Hard', difficulty: 3 };
const easy = { id: 'easy', title: 'Easy', difficulty: 1 };
const names = ['us', 'other', 'missing'];

test('current contributions include difficulty and positive-score leader bonuses', () => {
  assert.deepEqual(currentContribution(hard, { status: 'Pass', score: 73.99, rank: 1 }), { points: 25197, bonus: 3000 });
  assert.deepEqual(currentContribution(easy, { status: 'Pass', score: 80, rank: 2 }), { points: 8000, bonus: 0 });
  assert.deepEqual(currentContribution(hard, { status: 'Wrong Answer', score: 90, rank: 1 }), { points: 0, bonus: 0 });
  assert.deepEqual(currentContribution(hard, { status: 'Pass', score: 0, rank: 1 }), { points: 0, bonus: 0 });
  assert.equal(currentContribution({ difficulty: null }, { status: 'Pass', score: 80 }), null);
});
const submit = (team, score, sid, hour, rank, status = 'Pass') =>
  ({ team, score, sid, time: '2026-11-10T0' + hour + ':00:00Z', rank, status });
const snapshot = (hour, hardRows, easyRows) => ({
  ready: true, generated_at: Date.parse('2026-11-10T0' + hour + ':30:00Z') / 1000,
  total: { rows: names.map((team, i) => ({ team, score: 0, rank: i + 1, subs: 1 })) },
  problems: [hard, easy],
  by_problem: { hard: { complete: true, rows: hardRows }, easy: { complete: true, rows: easyRows } },
});

test('replays older public peaks, moves the first-place reward and flags only replacement submissions', () => {
  const old = snapshot(1, [submit('other', 85, 'old', 1, 1), submit('us', 72, 'us', 1, 2)],
    [submit('other', 60, 'same', 1, 1)]);
  const current = snapshot(2, [submit('us', 70, 'us', 1, 1), submit('other', 60, 'new', 2, 2)],
    [submit('other', 54, 'same', 1, 1), submit('missing', 0, 'fail', 2, 2, 'Wrong Answer')]);
  const original = createArchive();
  observeSnapshot(original, old);
  observeSnapshot(original, current);
  const archive = createArchive();
  mergeArchive(archive, JSON.parse(JSON.stringify(encodeArchive(original))));

  const { selected, ranked } = replayScores(current, archive, 'us');
  assert.equal(selected.replay, 21600);
  assert.equal(selected.replayRank, 2);
  assert.deepEqual(selected.drops, []);
  assert.deepEqual(replayScores(current, archive, 'other').ranked.map(row => row.replay), ranked.map(row => row.replay));
  assert.equal(ranked[0].team, 'other');
  assert.equal(ranked[0].replay, 35500);
  assert.deepEqual(ranked[0].drops.map(drop => [drop.problem.id, drop.earlier.score, drop.base]), [['hard', 8500, 6000]]);
  assert.equal(ranked[0].drops[0].earlier.rank, 1);
});

test('groups close scores without merging long chains or including rank 71', () => {
  const rows = [90, 89, 88, 87, 87, 86, 82, 81].map((score, index) =>
    ({ score, rank: index === 7 ? 71 : index + 1, status: 'Pass' }));
  const tiers = problemTiers(rows);
  assert.deepEqual(rows.map(row => tiers.get(row)), [1, 1, 1, 1, 1, 2, 3, undefined]);
});
