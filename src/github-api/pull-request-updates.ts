import {awaitedBlockingMap, awaitedForEach, log, shellQuote} from '@augment-vir/common';
import {runShellCommand} from '@augment-vir/node';
import {type SimpleGit} from 'simple-git';
import {LoggedError} from '../cli/logged.error.js';
import {
    checkout,
    doesBranchExistLocally,
    doesLocalBranchMatchRemote,
    fetchBranch,
    forcePush,
    rebaseOnto,
} from '../git/branch.js';
import {listPullRequests, type PullRequest} from './pull-request-data.js';

/** An open pull request and every open pull request stacked on top of it. */
export type StackedPullRequest = {
    pullRequest: Readonly<PullRequest>;
    children: StackedPullRequest[];
};

/**
 * Lists every open pull request stacked on top of the given branch, at any depth. Fetches each
 * stacked branch and throws if a local copy does not match its remote, so call this before pushing
 * or merging anything.
 */
export async function listStackedPullRequests({
    cwd,
    git,
    remoteName,
    branchName,
}: Readonly<{
    cwd: string;
    git: SimpleGit;
    remoteName: string;
    branchName: string;
}>): Promise<StackedPullRequest[]> {
    /** The return type annotation is required: without it, the recursion below fails with TS7023. */
    const childPullRequests = await listPullRequests(cwd, [
        `--base ${shellQuote(branchName)}`,
    ]);

    return await awaitedBlockingMap(childPullRequests, async (childPullRequest) => {
        const childBranchName = childPullRequest.headRefName;
        await fetchBranch(git, {
            branchName: childBranchName,
            remoteName,
        });
        if (
            (await doesBranchExistLocally(git, childBranchName)) &&
            !(await doesLocalBranchMatchRemote({
                git,
                branchName: childBranchName,
                remote: remoteName,
            }))
        ) {
            log.error(
                `Cannot update branch '${childBranchName}'.\nLocal branch does not match remote branch on '${remoteName}'.`,
            );
            throw new LoggedError();
        }

        return {
            pullRequest: childPullRequest,
            children: await listStackedPullRequests({
                cwd,
                git,
                remoteName,
                branchName: childBranchName,
            }),
        };
    });
}

/** Rebases and force pushes every pull request stacked on top of the given parent. */
export async function updateStackedPullRequest({
    git,
    parentPullRequest,
    stackedPullRequests,
    remoteName,
    isPostMerge,
}: {
    git: SimpleGit;
    parentPullRequest: Readonly<PullRequest>;
    /** From {@link listStackedPullRequests}, listed before the parent was pushed or merged. */
    stackedPullRequests: ReadonlyArray<Readonly<StackedPullRequest>>;
    remoteName: string;
    /**
     * Set to true only if the parent pull request has just been merged (rather than just been
     * updated). This indicates that any chained pull requests should rebase on that parent pull
     * request's _base_ branch rather than its _head_.
     */
    isPostMerge: boolean;
}): Promise<void> {
    if (!stackedPullRequests.length) {
        return;
    }

    log.faint(`${stackedPullRequests.length} child PRs detected.`);

    await awaitedForEach(stackedPullRequests, async ({pullRequest, children}) => {
        log.info(`Updating ${pullRequest.headRefName}...`);

        if (isPostMerge) {
            await fetchBranch(git, {
                branchName: parentPullRequest.baseRefName,
                remoteName,
            });
        }

        await checkout(git, pullRequest.headRefName);
        await rebaseOnto(
            git,
            isPostMerge
                ? {
                      newRef: [
                          remoteName,
                          parentPullRequest.baseRefName,
                      ].join('/'),
                      oldRef: parentPullRequest.headRefOid,
                  }
                : {
                      newRef: parentPullRequest.headRefName,
                      oldRef: parentPullRequest.headRefOid,
                  },
        );
        await forcePush(git);
        log.faint(`${pullRequest.headRefName} updated.`);

        await updateStackedPullRequest({
            git,
            parentPullRequest: pullRequest,
            stackedPullRequests: children,
            remoteName,
            /** Only the first update should ever use the base ref. Recursive calls never will. */
            isPostMerge: false,
        });
    });
}

export async function mergeCurrentPullRequest({
    cwd,
    pullRequestUrl,
    otherArgs,
}: {
    cwd: string;
    pullRequestUrl: string;
    otherArgs: ReadonlyArray<string>;
}) {
    const commandString = [
        'gh pr merge',
        ...otherArgs,
    ].join(' ');

    const commandResult = await runShellCommand(commandString, {
        cwd,
    });

    if (commandResult.error) {
        if (
            commandResult.stderr.includes(
                'is not mergeable: the base branch policy prohibits the merge',
            )
        ) {
            throw new Error(`Merge checks prevent merging. See ${pullRequestUrl} for details.`);
        } else {
            throw new Error(commandResult.stderr);
        }
    }
}
