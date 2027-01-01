import {shellQuote} from '@augment-vir/common';
import {runShellCommand} from '@augment-vir/node';
import {defineShape, exactShape, parseJsonWithShape} from 'object-shape-tester';
import {type SimpleGit} from 'simple-git';
import {getCurrentBranchName} from '../git/branch.js';

/** Shape for pull request data retrieved from GitHub. */
export const pullRequestShape = defineShape({
    /** The name of the branch that the pull request is merging into. */
    baseRefName: '',
    /** The name of the branch that is getting merged into another branch. */
    headRefName: '',
    /** Hidden ID string for the pull request. */
    id: '',
    title: '',
    isDraft: false,
    /** True when the pull request's head branch lives in a fork rather than in this repo. */
    isCrossRepository: false,
    /** Issue / pull request number. */
    number: 0,
    /** SHA of the HEAD commit of the pull request. */
    headRefOid: '',
    state: exactShape('OPEN'),
    url: '',
});

/** A pull request from GitHub. */
export type PullRequest = typeof pullRequestShape.runtimeType;

const pullRequestArrayShape = defineShape([pullRequestShape]);

const githubJsonPropertiesToList = Object.keys(pullRequestShape.default);

/** The `gh` CLI's own error output, so thrown errors say why it failed (auth, rate limit, etc.). */
function describeGhFailure({
    stderr,
    exitCode,
}: Readonly<{stderr: string; exitCode: number | undefined}>): string {
    return stderr.trim() || `gh exited with code ${exitCode ?? 'unknown'}`;
}

/** Finds a pull request on GitHub by its PR name. If no PR is found, an error is thrown. */
export async function getPullRequestByNumber(
    cwd: string,
    prNumber: number,
): Promise<Readonly<PullRequest>> {
    const commandResult = await runShellCommand(
        `gh pr view ${prNumber} --json ${githubJsonPropertiesToList.join(',')}`,
        {
            cwd,
        },
    );
    if (commandResult.error) {
        throw new Error(
            `Failed to find PR '${prNumber}' from GitHub: ${describeGhFailure(commandResult)}`,
        );
    }

    return parseJsonWithShape(commandResult.stdout, pullRequestShape);
}

/** Explicit `--limit` for `gh pr list`, which otherwise caps its output at 30. */
export const maxPullRequestListLength = 1000;

/** Build the `gh pr list` command shared by the list functions below. */
export function createPullRequestListCommand(filterArgs: ReadonlyArray<string> = []): string {
    return [
        'gh pr list',
        '--state open',
        `--limit ${maxPullRequestListLength}`,
        `--json ${githubJsonPropertiesToList.join(',')}`,
        ...filterArgs,
    ].join(' ');
}

/**
 * Get open pull requests from GitHub from the cwd's git repo, excluding pull requests from forks
 * (their head branch names are not branches in this repo). Filter args must already be shell
 * quoted.
 */
export async function listPullRequests(
    /** The repo directory to use the GitHub CLI from within. */
    cwd: string,
    filterArgs: ReadonlyArray<string>,
): Promise<ReadonlyArray<Readonly<PullRequest>>> {
    const commandResult = await runShellCommand(createPullRequestListCommand(filterArgs), {
        cwd,
    });
    if (commandResult.error) {
        throw new Error(`Failed to list PRs from GitHub: ${describeGhFailure(commandResult)}`);
    }

    const pullRequests = parseJsonWithShape(commandResult.stdout, pullRequestArrayShape);

    /** `gh` gives no truncation signal of its own. */
    if (pullRequests.length >= maxPullRequestListLength) {
        throw new Error(
            `Hit the max PR list length (${maxPullRequestListLength}). The PR list may be truncated.`,
        );
    }

    return pullRequests.filter((pullRequest) => !pullRequest.isCrossRepository);
}

/** Gets a currently open pull request from GitHub that is using the current git branch. */
export async function getCurrentBranchPullRequest(cwd: string, git: Readonly<SimpleGit>) {
    const currentBranchName = await getCurrentBranchName(git);

    if (!currentBranchName) {
        throw new Error('You are not currently on a branch.');
    }

    const branchPullRequests = await listPullRequests(cwd, [
        `--head ${shellQuote(currentBranchName)}`,
    ]);

    const currentPullRequest: Readonly<PullRequest> | undefined = branchPullRequests.find(
        (pullRequest) => pullRequest.headRefName === currentBranchName,
    );

    return {
        currentPullRequest,
        currentBranchName,
    };
}
