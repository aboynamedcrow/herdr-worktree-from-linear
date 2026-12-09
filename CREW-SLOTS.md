# Issue pane

The plugin opens and owns the Issue pane of each task workspace. A delivery finds the
pane by its `wfl-host` token, not by a label or a Crew token. The README section
"The Issue pane" lists the open rules, the delivery and the restart.

## Host list mode

The task worktree stores active Linear IDs as repeated `harkness.issues` values in
`config.worktree`. The host reads them with this command:

```sh
git -C <cwd> config --worktree --get-all harkness.issues
```

Each value must match `^[A-Z][A-Z0-9]*-[1-9][0-9]*$`. The host keeps
config order and removes duplicate IDs. Dot writes `harkness.managed-issues=true`
in the task worktree's `config.worktree` when it seeds the list. When this key
is `true`, an empty list shows ready text. The host does not read
`harkness.tracker`. If the key is absent or has another value, the host uses a
valid tracker ID when the list has no valid ID. With no valid ID, it shows
ready text. Dot owns all writes. No native test covers the managed key.

The host checks the list every two seconds. It keeps the selected ID while that ID
remains in the list. All hosts of one user on one Mac share one Linear fetcher. The
README section "One Linear fetcher per Mac" describes its files and its lock. The
leader host probes `updatedAt` for every shown ID in one bounded GraphQL call per
credential. It probes every 60 s for an ID in a focused pane or an open full view,
and every 5 min otherwise. Each ID keeps its own schedule from its first fetch. A
focused pane costs up to 60 probes per hour for each distinct schedule among its IDs. It
requests full details, one call per credential, only when a probe finds a changed ID
or an ID with no cache entry. `r` fetches now. Mixed Linear workspaces need separate
calls. A failed call keeps the last good details. A delivered ID outside the list stays selected until the list
changes. Delivery doesn't change pane focus. The host renames only its own
pane. Native pane behavior is `untested`.
