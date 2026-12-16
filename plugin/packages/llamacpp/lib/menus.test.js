import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLaunchWrapper } from './menus.js';

test('launch wrapper stays pure ASCII and passes root/bat through env vars', () => {
  const wrapper = buildLaunchWrapper({ choice: 2, answers: ['Y', ''], exitChoice: 5 });
  assert.deepEqual(wrapper.feed, ['2', 'Y', '', '', '5']);
  // The wrapper is written with the 'ascii' encoding: a non-ASCII path embedded
  // in it would turn into '?' and break cd/call under a Chinese user profile.
  assert.match(wrapper.content, /^[\t\n\r\x20-\x7e]*$/);
  assert.match(wrapper.content, /cd \/d "%DSH_LLAMACPP_ROOT%"/);
  assert.match(wrapper.content, /\( echo 2 & echo Y & echo\. & echo\. & echo 5 \)\|call "%DSH_LLAMACPP_BAT%"/);
});
