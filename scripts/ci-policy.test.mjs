import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedPaths, checkConclusion, docsOnly, githubMarketplaceChanged, isDocumentation, sharedChecksComplete, sharedWindowsStages } from './ci-policy.mjs';
import { planShadow } from './ci-shadow.mjs';

test('shadow planner proposes the registered Git closure without changing the gate', () => {
  const plan = planShadow([
    'Desktop/electron/task-workspaces.ts',
    'Desktop/src/ComposerWorkspace.tsx',
    'Desktop/scripts/verify-draft-worktrees.mjs',
  ]);
  assert.equal(plan.route, 'git-workflow-candidate');
  assert.equal(plan.confidence, 'candidate');
  assert.deepEqual(plan.proposedChecks.slice(0, 2), ['verify-git-workbench.mjs', 'verify-task-workspaces.mjs']);
  assert.equal(plan.gateChanged, false);
  assert.equal(plan.actualGate, 'full-integration');
});

test('shadow planner falls back for shared and unknown paths', () => {
  const plan = planShadow(['Desktop/src/main.tsx', 'Desktop/electron/unknown-feature.ts']);
  assert.equal(plan.route, 'full');
  assert.equal(plan.confidence, 'unknown');
  assert.deepEqual(plan.proposedChecks, []);
});

test('release signal always remains full integration', () => {
  const plan = planShadow(['Desktop/src/ComposerWorkspace.tsx'], { release: true });
  assert.equal(plan.route, 'full');
  assert.ok(plan.reasons.includes('release-signal'));
});

test('only explicitly scoped documentation skips integration', () => {
  for (const path of ['README.md', 'TODO.md', 'docs/PLUGIN_AUTHORING.md', 'docs/THEME_PACKS.md', 'docs/MACOS.md',
    'docs/CRON.md', 'docs/releases/v0.3.0.zh-CN.md', 'docs/acceptance/issue-5/README.md', 'assets/readme/screenshot.svg']) {
    assert.equal(isDocumentation(path), true, path);
  }
  for (const path of ['Desktop/README.md', 'Desktop/build/icon.png', 'scripts/test.md', 'assets/icon.svg', 'docs/unknown.md',
    'docs/plugin-schemas/dfsc.plugin.schema.json', 'examples/plugins/example/README.md',
    '.github/workflows/pr-ci.yml', 'Desktop/package.json', 'patches/step-code-desktop.patch', 'AGENTS.md']) {
    assert.equal(isDocumentation(path), false, path);
  }
  assert.equal(docsOnly([]), false);
  assert.equal(docsOnly(['README.md', 'Desktop/src/main.tsx']), false);
});

test('renames and copies inspect both paths; unusual filenames remain intact', () => {
  assert.deepEqual(changedPaths('R100\0Desktop/src/example.md\0docs/releases/example.md\0'), ['Desktop/src/example.md', 'docs/releases/example.md']);
  assert.equal(docsOnly(changedPaths('R100\0Desktop/src/example.md\0docs/releases/example.md\0')), false);
  assert.equal(docsOnly(changedPaths('R100\0README.md\0Desktop/README.md\0')), false);
  assert.deepEqual(changedPaths('C100\0README.md\0docs/releases/copy.md\0D\0TODO.md\0M\0docs/releases/with\nnewline.md\0'), ['README.md', 'docs/releases/copy.md', 'TODO.md', 'docs/releases/with\nnewline.md']);
  assert.throws(() => changedPaths('R100\0README.md\0'));
  assert.throws(() => changedPaths('M\0README.md'));
  assert.throws(() => changedPaths('unexpected\0README.md\0'));
});

test('native official marketplace acceptance selects only GitHub integration and verifier paths', () => {
  for (const path of ['.github/actions/verify-github-marketplace-https/verify.mjs',
    'github-marketplace/plugins/dfsc-github/step.plugin.json', 'Desktop/electron/github-workspace.ts',
    'Desktop/src/GitHubSettings.tsx', 'Desktop/src/github-contract.ts', 'Desktop/tests/github-rest.test.ts',
    'Desktop/scripts/verify-github-workspace.mjs']) assert.equal(githubMarketplaceChanged([path]), true, path);
  assert.equal(githubMarketplaceChanged(changedPaths('R100\0Desktop/electron/github-rest.ts\0Desktop/electron/rest.ts\0')), true);
  assert.equal(githubMarketplaceChanged(['README.md', 'Desktop/src/main.tsx', 'Desktop/electron/git-workbench.ts',
    'Desktop/tests/step-provider.test.ts', 'theme-marketplace/plugins/theme-a/README.md']), false);
});

test('only the two valid dependency outcomes pass the final gate', () => {
  const states = ['success', 'failure', 'cancelled', 'skipped', undefined];
  for (const classification of states) for (const documentation of states)
    for (const ui of states) for (const sessions of states) for (const runtime of states) {
    for (const route of ['true', 'false', '', undefined]) {
      const expected = classification === 'success' && (
        route === 'true' && documentation === 'success' && [ui, sessions, runtime].every(status => status === 'skipped')
        || route === 'false' && documentation === 'skipped' && [ui, sessions, runtime].every(status => status === 'success')
      );
      assert.equal(checkConclusion({
        changes: { result: classification, outputs: { 'docs-only': route } },
        documentation: { result: documentation },
        'windows-interface': { result: ui, outputs: { group: 'interface', complete: 'true', 'shared-complete': 'not-applicable' } },
        'windows-sessions': { result: sessions, outputs: { group: 'sessions', complete: 'true', 'shared-complete': 'not-applicable' } },
        'windows-runtime': { result: runtime, outputs: { group: 'runtime', complete: 'true', 'shared-complete': 'true' } },
      }), expected);
    }
  }
});

test('missing, renamed, malformed and unexpected jobs cannot pass the gate', () => {
  const valid = {
    changes: { result: 'success', outputs: { 'docs-only': 'false' } },
    documentation: { result: 'skipped' },
    'windows-interface': { result: 'success', outputs: { group: 'interface', complete: 'true', 'shared-complete': 'not-applicable' } },
    'windows-sessions': { result: 'success', outputs: { group: 'sessions', complete: 'true', 'shared-complete': 'not-applicable' } },
    'windows-runtime': { result: 'success', outputs: { group: 'runtime', complete: 'true', 'shared-complete': 'true' } },
  };
  assert.equal(checkConclusion(valid), true);
  for (const key of Object.keys(valid)) {
    const missing = { ...valid };
    delete missing[key];
    assert.equal(checkConclusion(missing), false, key);
    assert.equal(checkConclusion({ ...valid, [key]: null }), false, key);
  }
  assert.equal(checkConclusion({ ...valid, windows: { result: 'success' } }), false);
  assert.equal(checkConclusion(undefined), false);
  assert.equal(checkConclusion({}), false);
  for (const key of ['windows-interface', 'windows-sessions', 'windows-runtime']) {
    for (const outputs of [undefined, {}, { complete: 'true' }, { group: 'wrong', complete: 'true' },
      { group: key.slice(8), complete: 'false' }, { group: key.slice(8), complete: true }]) {
      assert.equal(checkConclusion({ ...valid, [key]: { result: 'success', outputs } }), false);
    }
  }
  assert.equal(checkConclusion({ ...valid, 'windows-sessions': valid['windows-interface'] }), false);
  for (const key of ['windows-interface', 'windows-sessions', 'windows-runtime']) {
    for (const value of [undefined, '', 'false', true, key === 'windows-runtime' ? 'not-applicable' : 'true']) {
      const changed = structuredClone(valid);
      changed[key].outputs['shared-complete'] = value;
      assert.equal(checkConclusion(changed), false);
    }
  }
});

test('only runtime can attest the exact set of successful shared checks', () => {
  const steps = Object.fromEntries(sharedWindowsStages.map(stage => [stage, 'success']));
  assert.equal(sharedChecksComplete('runtime', steps), true);
  for (const group of ['interface', 'sessions', '', undefined])
    assert.ok(!sharedChecksComplete(group, steps));
  assert.ok(!sharedChecksComplete('runtime', undefined));
  assert.ok(!sharedChecksComplete('runtime', { ...steps, extra: 'success' }));
  for (const stage of sharedWindowsStages) {
    for (const state of ['skipped', 'failure', 'cancelled', undefined]) {
      assert.ok(!sharedChecksComplete('runtime', { ...steps, [stage]: state }));
    }
    const missing = { ...steps };
    delete missing[stage];
    assert.ok(!sharedChecksComplete('runtime', missing));
  }
});
