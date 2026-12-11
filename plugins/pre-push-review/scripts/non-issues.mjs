/**
 * The repository's known non-issues: REVIEW.md as committed on the base branch.
 *
 * It is read with `git show <ref>:REVIEW.md`, never from the working tree or the index, so a
 * change under review cannot write its own excuses: an edit to REVIEW.md takes effect once it is
 * merged. The panel tells the reviewers not to report what it lists, and that it never excuses a
 * critical defect.
 */
import { execFileSync } from 'child_process';

export const NON_ISSUES_MAX = 4000;
const REF_NAME = /^[\w.\/-]+$/;

/** REVIEW.md at `ref`, cut at NON_ISSUES_MAX characters; '' when there is no ref, no file or no repo. */
export function loadNonIssues(ref, cwd = process.cwd()) {
  if (!ref || !REF_NAME.test(ref)) return '';
  try {
    return execFileSync('git', ['show', `${ref}:REVIEW.md`], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim()
      .slice(0, NON_ISSUES_MAX);
  } catch {
    return '';
  }
}
