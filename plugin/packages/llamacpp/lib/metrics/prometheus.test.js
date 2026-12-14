import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalMetricName, parsePrometheus, summarizePrometheus } from './prometheus.js';

test('parses comments, labels, timestamps and escapes', () => {
  const text = [
    '# HELP llamacpp:prompt_tokens_total Number of prompt tokens processed',
    '# TYPE llamacpp:prompt_tokens_total counter',
    'llamacpp:prompt_tokens_total 120',
    'llamacpp:prompt_tokens_total{slot="0"} 30 1700000000000',
    'llamacpp:spec_decode_num_accepted_tokens_per_pos_total{position="0"} 5',
    'llamacpp:spec_decode_num_accepted_tokens_per_pos_total{position="1"} 3',
    'weird_metric{label="a\\"b\\\\c"} 1.5',
    'bad line without value',
    'also_bad value',
    '',
  ].join('\n');
  const samples = parsePrometheus(text);
  assert.equal(samples.length, 5);
  assert.deepEqual(samples[1].labels, { slot: '0' });
  assert.equal(samples[1].value, 30);
  assert.equal(samples[0].value, 120);
  assert.deepEqual(samples[4].labels, { label: 'a"b\\c' });
  assert.equal(samples[4].value, 1.5);
});

test('summary folds llamacpp: metrics and computes draft acceptance', () => {
  const text = [
    'llamacpp:prompt_tokens_total 100',
    'llamacpp:prompt_tokens_cached_total 20',
    'llamacpp:prompt_seconds_total 0.5',
    'llamacpp:tokens_predicted_total 50',
    'llamacpp:tokens_predicted_seconds_total 1.0',
    'llamacpp:n_decode_total 25',
    'llamacpp:n_tokens_max 1500',
    'llamacpp:spec_decode_num_draft_tokens_total 100',
    'llamacpp:spec_decode_num_accepted_tokens_total 49',
    'llamacpp:spec_decode_num_drafts_total 25',
    'llamacpp:prompt_tokens_seconds 200',
    'llamacpp:predicted_tokens_seconds 50',
    'llamacpp:requests_processing 1',
    'llamacpp:requests_deferred 0',
    'llamacpp:n_busy_slots_per_decode 1.25',
  ].join('\n');
  const summary = summarizePrometheus(parsePrometheus(text));
  assert.equal(summary.promptTokensTotal, 100);
  assert.equal(summary.promptTokensCachedTotal, 20);
  assert.equal(summary.tokensPredictedTotal, 50);
  assert.equal(summary.nDecodeTotal, 25);
  assert.equal(summary.draftTokensTotal, 100);
  assert.equal(summary.draftAcceptedTotal, 49);
  assert.equal(summary.draftAcceptance, 0.49);
  assert.equal(summary.promptTokensPerSecond, 200);
  assert.equal(summary.predictedTokensPerSecond, 50);
  assert.equal(summary.busySlotsPerDecode, 1.25);
  assert.equal(summary.sampleCount, 15);
});

test('older llama_server_ names and per-position accepted tokens are supported', () => {
  assert.equal(canonicalMetricName('llama_server_prompt_tokens_total'), 'prompt_tokens_total');
  assert.equal(canonicalMetricName('llamacpp:prompt_tokens_total'), 'prompt_tokens_total');
  const text = [
    'llama_server_spec_decode_num_draft_tokens_total 10',
    'llama_server_spec_decode_num_accepted_tokens_per_pos_total{position="0"} 4',
    'llama_server_spec_decode_num_accepted_tokens_per_pos_total{position="1"} 2',
    'llama_server_predicted_tokens_seconds 42.5',
  ].join('\n');
  const summary = summarizePrometheus(parsePrometheus(text));
  assert.equal(summary.draftAcceptedTotal, 6);
  assert.equal(summary.draftAcceptance, 0.6);
  assert.equal(summary.predictedTokensPerSecond, 42.5);
  assert.equal(summary.promptTokensPerSecond, null);
  assert.equal(summary.draftTokensTotal, 10);
});

test('empty or garbage input degrades to nulls instead of throwing', () => {
  assert.deepEqual(parsePrometheus(''), []);
  const summary = summarizePrometheus(parsePrometheus('# only comments\nnot a metric\n'));
  assert.equal(summary.sampleCount, 0);
  assert.equal(summary.draftAcceptance, null);
  assert.equal(summary.promptTokensTotal, null);
  assert.deepEqual(summarizePrometheus([]), {
    promptTokensTotal: null,
    promptTokensCachedTotal: null,
    promptSecondsTotal: null,
    tokensPredictedTotal: null,
    tokensPredictedSecondsTotal: null,
    nDecodeTotal: null,
    nTokensMax: null,
    draftTokensTotal: null,
    draftAcceptedTotal: null,
    draftStepsTotal: null,
    promptTokensPerSecond: null,
    predictedTokensPerSecond: null,
    requestsProcessing: null,
    requestsDeferred: null,
    busySlotsPerDecode: null,
    draftAcceptance: null,
    sampleCount: 0,
  });
});
