import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rulesText = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf-8');

test('Dirty Dozen 1 & 2: Enforces authenticated ownerId match and email_verified == true', () => {
  assert.ok(rulesText.includes('request.auth != null && request.auth.token.email_verified == true'));
  assert.ok(rulesText.includes('data.ownerId == request.auth.uid'));
});

test('Dirty Dozen 3: Enforces strict key allowlist (hasAll & hasOnly) to reject shadow fields', () => {
  assert.ok(rulesText.includes('data.keys().hasAll('));
  assert.ok(rulesText.includes('data.keys().hasOnly('));
  assert.ok(rulesText.includes('incoming().diff(existing()).affectedKeys().hasOnly('));
});

test('Dirty Dozen 4 & 5: Enforces path ID regex hardening and encryptedSession 8192 byte cap', () => {
  assert.ok(rulesText.includes("id.matches('^[a-zA-Z0-9_\\\\-]+$')"));
  assert.ok(rulesText.includes('data.encryptedSession.size() <= 8192'));
});

test('Dirty Dozen 6: Enforces Global Consistency Invariant on Task creation against parent Account', () => {
  assert.ok(rulesText.includes('exists(/databases/$(database)/documents/accounts/$(incoming().accountId))'));
  assert.ok(rulesText.includes('get(/databases/$(database)/documents/accounts/$(incoming().accountId)).data.ownerId == request.auth.uid'));
});

test('Dirty Dozen 7 & 8: Enforces immutable createdAt/ownerId and server timestamp request.time', () => {
  assert.ok(rulesText.includes('incoming().ownerId == existing().ownerId'));
  assert.ok(rulesText.includes('incoming().createdAt == existing().createdAt'));
  assert.ok(rulesText.includes('incoming().createdAt == request.time'));
  assert.ok(rulesText.includes('incoming().updatedAt == request.time'));
});

test('Dirty Dozen 9, 10, 11, 12: Enforces terminal task locking, query enforcer on list, append-only logs, and official_meta oauthFlow', () => {
  assert.ok(rulesText.includes("existing().status != 'completed'"));
  assert.ok(rulesText.includes('allow list: if isSignedIn() && existing().ownerId == request.auth.uid;'));
  assert.ok(rulesText.includes('allow update: if false;'));
  assert.ok(rulesText.includes("data.authProvider == 'official_meta'"));
  assert.ok(rulesText.includes("data.oauthFlow == 'instagram_login' || data.oauthFlow == 'facebook_login'"));
});

test('ScheduledPost Rules: Enforces isValidScheduledPost, parent account ownership, and terminal published lock', () => {
  assert.ok(rulesText.includes('function isValidScheduledPost(data)'));
  assert.ok(rulesText.includes('match /scheduledPosts/{postId}'));
  assert.ok(rulesText.includes("existing().status != 'published'"));
  assert.ok(rulesText.includes('data.caption.size() <= 2200'));
  assert.ok(rulesText.includes('data.postsPerDay >= 1 && data.postsPerDay <= 10'));
});

