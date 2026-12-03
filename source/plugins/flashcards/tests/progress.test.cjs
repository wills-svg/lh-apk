'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { statistics } = require('../src/statistics.cjs');
const day = n => +new Date(2026, 0, n, 12);
const schedule = { state: 2, stability: 10, last_review: day(5), due: day(15) };
test('a ten-day stability predicts 90% recall after ten study days, not ten mastered ideas', () => {
  const propositions = Object.fromEntries(Array.from({length:10}, (_, i) => [i, {origin:'manual', cues:[{}], schedule}]));
  const state = { settings: {dayStart:4, weeklyTarget:5}, propositions, reviews: [
    {at:day(15), before:schedule, rating:1}, {at:day(15), before:schedule, rating:4}, {at:day(9), rating:3}, {at:day(8), rating:3},
  ]};
  assert.deepEqual(statistics(state,new Set(),day(15)).progress, {studied:10, estimated:9, activeDays:2, target:5, samples:2, remembered:1, predicted:90});
});
test('no usable schedule or graded reviews gives no recall or calibration evidence', () => {
  const p = statistics({settings:{dayStart:4},propositions:{},reviews:[]}, new Set(),day(15)).progress;
  assert.deepEqual(p,{studied:0, estimated:0, activeDays:0,target:3,samples:0,remembered:0,predicted:null});
});
