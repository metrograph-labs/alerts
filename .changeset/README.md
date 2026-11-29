# Changesets

A changeset records a change to a published package and the version step of that change. To add a changeset, start `pnpm changeset` and answer the questions. Do not change the `version` of a `package.json` by hand.

- The core `@mark1russell7/alerts` is the only published package. Each other package is private, and gets no version and no change log.
- The check `changesets` of CI fails a pull request that changes the core and has no changeset.
- Before 1.0.0, a feature or a fix is a `patch` step, and a break is a `minor` step.

The merge to `main` opens or updates the pull request "Version the packages". The merge of that pull request publishes the new version. `RELEASING.md` of the template tells the steps.
