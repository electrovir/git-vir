import {assert} from '@augment-vir/assert';
import {describe, it} from '@augment-vir/test';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {simpleGit} from 'simple-git';
import {doesBranchExistLocally} from './branch.js';

describe(doesBranchExistLocally.name, () => {
    it('detects existing and missing local branches', async () => {
        const repoDir = await mkdtemp(join(tmpdir(), 'git-vir-branch-'));

        try {
            const git = simpleGit(repoDir);
            await git.init();
            await git.raw([
                '-c',
                'user.name=Test',
                '-c',
                'user.email=test@example.com',
                'commit',
                '--allow-empty',
                '--message',
                'first',
            ]);
            await git.raw([
                'branch',
                'feature',
            ]);

            assert.deepEquals(
                [
                    await doesBranchExistLocally(git, 'feature'),
                    await doesBranchExistLocally(git, 'missing'),
                ],
                [
                    true,
                    false,
                ],
            );
        } finally {
            await rm(repoDir, {
                recursive: true,
                force: true,
            });
        }
    });
});
