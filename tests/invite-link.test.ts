import assert from 'node:assert/strict';
import test from 'node:test';
import { inviteFragment, isInviteToken } from '../web/src/invite-link.js';

const origin = 'https://example.test';
const fragment = '#/i/abc-123_ABC-123_ABC-123';

test('pasted invitations only return the local invitation fragment', () => {
  for (const prefix of ['', '/', origin + '/', origin + '/site/']) {
    assert.equal(inviteFragment(' ' + prefix + fragment + '\n', origin), fragment);
  }
  assert.equal(isInviteToken('a'.repeat(22)), true);
  assert.equal(isInviteToken('a'.repeat(256)), true);
});

test('foreign URLs, non-invite routes and malformed tokens stay on the gate', () => {
  for (const prefix of ['https://elsewhere.test/', 'https://example.test.net/', 'http://example.test/', 'https://other@example.test/', 'javascript:', '//example.test/', '/?q=foo']) {
    assert.equal(inviteFragment(prefix + fragment, origin), null);
  }
  for (const value of ['', '#/admin', '#/i/' + 'a'.repeat(21), '#/i/' + 'a'.repeat(257), fragment + '/more', fragment + '?q', fragment + '%20', fragment + '\na']) {
    assert.equal(inviteFragment(value, origin), null);
  }
});
