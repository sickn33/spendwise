import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const scanner = join(import.meta.dirname, 'check-privacy.mjs');
const prePushHook = join(import.meta.dirname, '..', '.githooks', 'pre-push');
const privateEmail = ['person', 'private.test'].join('@');
const noreplyEmail = ['EXAMPLE_FIXTURE', 'users.noreply.github.com'].join('@');

function fixtureRepo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'spendwise-privacy-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  git(cwd, ['init', '--quiet']);
  git(cwd, ['config', 'user.name', 'SpendWise Test']);
  git(cwd, ['config', 'user.email', noreplyEmail]);
  return cwd;
}

function git(cwd, args, env = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function scan(cwd, args, env = {}) {
  return spawnSync(process.execPath, [scanner, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

function commit(cwd, message, env) {
  git(cwd, ['add', '--all']);
  git(cwd, ['commit', '-m', message], env);
  return git(cwd, ['rev-parse', 'HEAD']).trim();
}

test('fails closed and redacts the path when a tracked file cannot be read', t => {
  const cwd = fixtureRepo(t);
  const filename = `EXAMPLE_${privateEmail}.txt`;
  const path = join(cwd, filename);
  writeFileSync(path, 'synthetic fixture\n');
  commit(cwd, 'track fixture');
  rmSync(path);
  mkdirSync(path);

  const result = scan(cwd, []);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\[redacted-email\]: unable to inspect tracked file/u);
  assert.ok(!result.stderr.includes(privateEmail));
});

test('allows example.com in files but rejects it in Git identity metadata', t => {
  const cwd = fixtureRepo(t);
  const exampleEmail = ['EXAMPLE_FIXTURE', 'example.com'].join('@');
  const identity = { GIT_AUTHOR_EMAIL: noreplyEmail, GIT_COMMITTER_EMAIL: noreplyEmail };
  writeFileSync(join(cwd, 'fixture.txt'), `Contact fixture: ${exampleEmail}\n`);
  const base = commit(cwd, 'track synthetic contact', identity);
  git(cwd, ['tag', '-a', 'v-clean', '-m', 'clean metadata'], identity);
  const clean = scan(cwd, ['--check-config', '--check-identity', '--check-tag', 'v-clean'], identity);
  assert.equal(clean.status, 0, clean.stderr);

  for (const [variable, role] of [['GIT_AUTHOR_EMAIL', 'author'], ['GIT_COMMITTER_EMAIL', 'committer']]) {
    const invalidIdentity = { ...identity, [variable]: exampleEmail };
    const effective = scan(cwd, ['--check-identity'], invalidIdentity);
    assert.equal(effective.status, 1);
    assert.match(effective.stderr, new RegExp(`effective ${role} email must use a GitHub noreply address`, 'u'));
    assert.ok(!effective.stderr.includes(exampleEmail));

    writeFileSync(join(cwd, 'fixture.txt'), `${role} fixture: ${exampleEmail}\n`);
    const ref = commit(cwd, `example ${role}`, invalidIdentity);
    const historical = scan(cwd, ['--check-commit', ref]);
    assert.equal(historical.status, 1);
    assert.match(historical.stderr, /author and committer emails must use GitHub noreply addresses/u);
    assert.ok(!historical.stderr.includes(exampleEmail));
  }

  git(cwd, ['tag', '-a', 'v-example', '-m', 'invalid tagger metadata', base], {
    ...identity,
    GIT_COMMITTER_EMAIL: exampleEmail,
  });
  const annotated = scan(cwd, ['--check-tag', 'refs/tags/v-example']);
  assert.equal(annotated.status, 1);
  assert.match(annotated.stderr, /tagger email must use a GitHub noreply address/u);
  assert.ok(!annotated.stderr.includes(exampleEmail));
});

test('blocks identities, historical trees, filenames, logs, and annotated tags', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'spendwise-privacy-'));
  const remote = mkdtempSync(join(tmpdir(), 'spendwise-privacy-remote-'));
  try {
    git(cwd, ['init', '--quiet']);
    git(remote, ['init', '--bare', '--quiet']);
    git(cwd, ['config', 'user.name', 'SpendWise Test']);
    git(cwd, ['config', 'user.email', noreplyEmail]);
    mkdirSync(join(cwd, 'scripts'));
    mkdirSync(join(cwd, '.githooks'));
    cpSync(scanner, join(cwd, 'scripts', 'check-privacy.mjs'));
    cpSync(prePushHook, join(cwd, '.githooks', 'pre-push'));
    chmodSync(join(cwd, '.githooks', 'pre-push'), 0o755);

    writeFileSync(join(cwd, 'safe.txt'), 'safe fixture\n');
    const base = commit(cwd, 'safe baseline');
    git(cwd, ['remote', 'add', 'origin', remote]);
    git(cwd, ['push', 'origin', 'HEAD:refs/heads/main']);
    git(cwd, ['fetch', 'origin']);

    const identityResult = scan(cwd, ['--check-identity'], {
      GIT_AUTHOR_EMAIL: privateEmail,
      GIT_COMMITTER_EMAIL: privateEmail,
    });
    assert.equal(identityResult.status, 1);
    assert.doesNotMatch(identityResult.stderr, new RegExp(privateEmail, 'u'));
    assert.match(identityResult.stderr, /effective author email/u);
    assert.match(identityResult.stderr, /effective committer email/u);

    const privateFilename = `fixture-${privateEmail}.txt`;
    writeFileSync(join(cwd, privateFilename), `also ${privateEmail}\n`);
    git(cwd, ['add', privateFilename]);
    const filenameResult = scan(cwd, ['--staged']);
    assert.equal(filenameResult.status, 1);
    assert.doesNotMatch(filenameResult.stderr, new RegExp(privateEmail, 'u'));
    assert.match(filenameResult.stderr, /\[redacted-email\]/u);

    const refResult = scan(cwd, ['--check-ref-name', `refs/heads/${privateEmail}`]);
    assert.equal(refResult.status, 1);
    assert.doesNotMatch(refResult.stderr, new RegExp(privateEmail, 'u'));
    assert.match(refResult.stderr, /Git ref name contains a disallowed email address/u);

    const leakedCommit = commit(cwd, 'temporary unsafe tree');
    rmSync(join(cwd, privateFilename));
    const cleanHead = commit(cwd, 'remove unsafe tree');
    const rangeResult = scan(cwd, ['--check-range', base, cleanHead]);
    assert.equal(rangeResult.status, 1);
    assert.doesNotMatch(rangeResult.stderr, new RegExp(privateEmail, 'u'));
    assert.match(rangeResult.stderr, new RegExp(leakedCommit, 'u'));

    const zeroOid = '0000000000000000000000000000000000000000';
    const privateRemoteRefResult = spawnSync(join(cwd, '.githooks', 'pre-push'), ['origin', remote], {
      cwd,
      encoding: 'utf8',
      input: `refs/heads/main ${cleanHead} refs/heads/${privateEmail} ${zeroOid}\n`,
    });
    assert.equal(privateRemoteRefResult.status, 1);
    assert.doesNotMatch(privateRemoteRefResult.stderr, new RegExp(privateEmail, 'u'));
    assert.match(privateRemoteRefResult.stderr, /Git ref name contains a disallowed email address/u);

    git(cwd, ['-c', `user.email=${privateEmail}`, 'tag', '-a', 'v-private', '-m', 'safe tag message']);
    const tagResult = scan(cwd, ['--check-tag', 'refs/tags/v-private']);
    assert.equal(tagResult.status, 1);
    assert.doesNotMatch(tagResult.stderr, new RegExp(privateEmail, 'u'));
    assert.match(tagResult.stderr, /tagger email must use a GitHub noreply address/u);

    git(cwd, ['tag', '-a', 'v-clean', '-m', 'safe tag message', cleanHead]);
    const ancestorResult = spawnSync(join(cwd, '.githooks', 'pre-push'), ['origin', remote], {
      cwd,
      encoding: 'utf8',
      input: `refs/tags/v-clean ${git(cwd, ['rev-parse', 'refs/tags/v-clean']).trim()} refs/tags/v-clean ${zeroOid}\n`,
    });
    assert.equal(ancestorResult.status, 1);
    assert.doesNotMatch(ancestorResult.stderr, new RegExp(privateEmail, 'u'));
    assert.match(ancestorResult.stderr, new RegExp(leakedCommit, 'u'));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(remote, { recursive: true, force: true });
  }
});
