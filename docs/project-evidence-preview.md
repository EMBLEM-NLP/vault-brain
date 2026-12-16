# Preview evidence for an issue and pull request

From the repository's Actions tab, select **Preview issue and PR evidence**,
choose the default branch, and enter the two exact numbers. The PR must
target this repository and contain a standalone `Refs #20` line (a comma
separated list is also supported), or begin a line with `Related to #20.`. This is a declared cross-reference, not a
closing link. The job refuses mismatched IDs and emits no evidence if the head
or linkage changes during its reads.

Copy the proposed Markdown from the job summary if it is useful. It reports
the current PR head and observed Actions/check outcomes; missing, skipped, and
pending checks are not passes. This is not a branch-protection or acceptance
verdict. The workflow reads repository metadata and writes only its run
summary, never issue, PR, or Project data. It never checks out the PR head.

GitHub only receives `workflow_dispatch` events once the workflow exists
on the default branch. The draft alone cannot run it. Test without tokens or
API calls from a checkout with Python 3 and Node:

```sh
node --test test/project-evidence-preview.test.mjs
```

