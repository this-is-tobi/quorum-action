# Quorum action 🗳️

Review pull requests with [quorum](https://github.com/this-is-tobi/quorum), an AI code review CLI. This GitHub Action runs it on a pull request, with the model key in one job and the write token in another, and posts the review as a summary comment, line comments and code scanning alerts.

## Usage

The review runs in two jobs. The `review` job holds the model key and no write permission. The `post` job holds a write token and no key. There are two ways to write them.

### Form 1: the reusable workflow

The shortest way. Save this as `.github/workflows/quorum.yml`:

```yaml
name: quorum

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]

permissions: {}

concurrency:
  group: ${{ github.workflow }}-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  quorum:
    uses: this-is-tobi/quorum-action/.github/workflows/review.yml@<commit> # v0.1.0
    permissions:
      actions: read
      contents: read
      pull-requests: write
      security-events: write
    secrets:
      api-key: ${{ secrets.QUORUM_API_KEY }}
```

Pin the workflow by the commit of a release, with its tag in a comment, as above. This command prints the commit of `v0.1.0`, in the first column. If the tag is annotated, it prints two lines, and the commit is the one of `v0.1.0^{}`:

```bash
git ls-remote --tags https://github.com/this-is-tobi/quorum-action v0.1.0
```

For a first try, `@v0` stands in for the commit: `uses: this-is-tobi/quorum-action/.github/workflows/review.yml@v0`. It moves with each release, so pin a commit once it works.

Then add the key and the provider to the repository's settings: the secret `QUORUM_API_KEY`, and up to three variables, which the workflow reads when no `with:` input sets them:

| Name | Kind | Holds |
| --- | --- | --- |
| `QUORUM_API_KEY` | Secret | The provider's key. Without it the review is skipped with a notice, unless the provider needs none |
| `QUORUM_PRESET` | Variable | One of quorum's [presets](https://github.com/this-is-tobi/quorum/blob/main/docs/20-using/30-providers.md#presets), such as `openai`, `anthropic`, `gemini`, or a local server's `ollama`, `lmstudio`, `llamacpp` or `vllm` |
| `QUORUM_MODEL` | Variable | The model's id at that provider |
| `QUORUM_CONTEXT_TOKENS` | Variable | The model's context window, in tokens |

The same settings as inputs, for a repository that keeps them in the file. Add them to the calling job, beside `uses:`:

```yaml
with:
  preset: openai
  model: ${{ vars.QUORUM_MODEL }}
  context-tokens: "131072"
  profiles: security,code-review
```

When you want more than one provider, lenses of your own or rules, put them in a quorum config file of the base branch and name it with `with: config: .github/quorum.yaml`.

### Form 2: the actions

For a self-hosted runner, steps of your own around the review, or an organisation under GitHub's SHA-pinning policy. It calls the `review` and `post` actions directly, so it needs neither `$/` nor a particular runner version:

```yaml
name: quorum

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]

permissions: {}

concurrency:
  group: ${{ github.workflow }}-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  review:
    if: github.event.pull_request.head.repo.full_name == github.repository && !github.event.pull_request.draft
    runs-on: [self-hosted, linux, arm64]
    timeout-minutes: 45
    permissions:
      contents: read
    outputs:
      result-id: ${{ steps.review.outputs.result-id }}
      outcome: ${{ steps.review.outputs.outcome }}
    steps:
    - name: Check out the base, with the history the range needs
      uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      with:
        ref: ${{ github.event.pull_request.base.sha }}
        fetch-depth: 0
        persist-credentials: false
    - name: Review the pull request
      id: review
      uses: this-is-tobi/quorum-action/review@<commit> # v0.1.0
      with:
        preset: ollama
        model: ${{ vars.QUORUM_MODEL }}
        context-tokens: ${{ vars.QUORUM_CONTEXT_TOKENS }}
        timeout-minutes: 45

  post:
    needs: review
    if: ${{ !cancelled() && needs.review.result != 'skipped' && needs.review.result != 'cancelled' && needs.review.outputs.outcome != 'skipped' }}
    runs-on: [self-hosted, linux, arm64]
    timeout-minutes: 15
    permissions:
      actions: read
      contents: read
      pull-requests: write
      security-events: write
    steps:
    - name: Post the review on the pull request
      uses: this-is-tobi/quorum-action/post@<commit> # v0.1.0
      with:
        result-id: ${{ needs.review.outputs.result-id }}
```

`preset: ollama` is a local server, so no key is needed and none is passed. Pin both actions to the same commit: the post job then runs the quorum that the review job ran. The `timeout-minutes` of the action is the job's: quorum's own deadline is derived from it ([Limits](#limits)).

## Settings

These are the settings of the reusable workflow, form 1. Form 2 takes the inputs of the actions: [The actions](#the-actions).

### Secrets

Both are optional, and the review job is the only one that reads them.

| Secret | Holds |
| --- | --- |
| `api-key` | The model key. Form 1 passes the repository secret `QUORUM_API_KEY` as it. It reaches the review step alone, and nothing prints it. With none, the review is skipped with a notice, unless the provider needs no key (`keyless: true`, or the local presets `ollama`, `lmstudio`, `llamacpp` and `vllm`). With `on-no-key: fail` it fails instead |
| `voter-api-key` | The key of the voter's provider, when the voter has a provider of its own |

### Variables

A variable is read when its input is empty. The review job's summary says where each setting came from, and never its value, but for the config file's path and the review deadline.

| Variable | Stands in for |
| --- | --- |
| `QUORUM_PRESET` | `preset` |
| `QUORUM_BASE_URL` | `base-url` |
| `QUORUM_MODEL` | `model` |
| `QUORUM_CONTEXT_TOKENS` | `context-tokens` |
| `QUORUM_VOTER_PRESET` | `voter-preset` |
| `QUORUM_VOTER_BASE_URL` | `voter-base-url` |
| `QUORUM_VOTER_MODEL` | `voter-model` |
| `QUORUM_VOTER_CONTEXT_TOKENS` | `voter-context-tokens` |
| `QUORUM_PROFILES` | `profiles` |

### Inputs

| Input | Description | Default |
| --- | --- | --- |
| `preset` | quorum's provider preset, such as `ollama`, `lmstudio`, `llamacpp`, `vllm`, `openai` or `anthropic`. Empty leaves the provider to the config file or to quorum's defaults | - |
| `base-url` | The provider's base URL. Empty leaves it to the preset, the config file or quorum's defaults | - |
| `model` | The model's id. Empty leaves it to the config file or to quorum's defaults | - |
| `context-tokens` | The model's context window in tokens. Empty leaves it to the config file or to quorum's defaults | - |
| `voter-preset` | The voter's provider preset. Empty leaves the voter to the finder's provider | - |
| `voter-base-url` | The voter provider's base URL | - |
| `voter-model` | The voter model's id | - |
| `voter-context-tokens` | The voter model's context window in tokens | - |
| `config` | A quorum config file of the base branch, a path relative to the repository's root with no `..` in it. Empty names none | - |
| `profiles` | The profiles to run, separated by commas. Empty leaves quorum's default | - |
| `keyless` | `true` when the provider needs no key, so that a missing `api-key` is no reason to skip | `false` |
| `on-no-key` | What a missing key does, for a provider that needs one: `skip`, with a notice, or `fail` | `skip` |
| `review-drafts` | Review a draft pull request too. Otherwise a draft is skipped until it is ready for review | `false` |
| `comments` | What to post: `both`, the summary comment and the line comments; `summary`, the summary comment alone; or `lines`, the line comments alone | `both` |
| `comment-profiles` | Post line comments of these profiles only, separated by commas. Empty posts every profile's | - |
| `comment-confidence` | Post line comments at these confidences only, separated by commas: `high`, `medium`, `low` or `unreviewed`. Empty posts every confidence | - |
| `max-comments` | At most this many line and file comments per push, a whole number from 1 to 25. The others stay in the summary comment | `20` |
| `code-scanning` | Upload the SARIF to code scanning: `auto`, on a public repository only; `true`; or `false` | `auto` |
| `runs-on` | The runner, as a JSON label or array of labels, such as `"ubuntu-latest"` or `["self-hosted", "linux"]` | `["ubuntu-latest"]` |
| `timeout-minutes` | The review job's timeout in minutes. quorum's own deadline is 10 minutes less, so that its result is written before the job stops | `45` |
| `quorum-version` | Another quorum release than the one this version of the Action pins, three numbers separated by dots, such as `0.21.0`. Any other release is checked by its build attestation, which needs the GitHub CLI | - |

### Outputs

| Output | Description |
| --- | --- |
| `result-id` | The id of the artifact that holds `quorum-result.json`, the public view. Empty when no result was written |
| `outcome` | What the review came to: `skipped`, `pass`, `findings`, `incomplete`, `interrupted` or `error` |

## The actions

The reusable workflow is made of the `review` and `post` actions. Use them directly for form 2. A run needs `setup` only when it runs quorum itself.

### `setup`

Installs quorum. It is the action at the root of the repository: `uses: this-is-tobi/quorum-action@<commit>`. It runs on Linux and macOS runners, x64 or arm64, and `review` and `post` install quorum the same way.

It downloads quorum's binary for the runner and checks its SHA-256 against `quorum.pin`, which holds the quorum release this commit of the Action runs. It then puts the binary in `$RUNNER_TEMP/quorum-action/bin`, adds that directory to the `PATH`, and checks that `quorum --version` prints the release.

Another release is checked by its build attestation instead, with `gh attestation verify` ([the command](https://cli.github.com/manual/gh_attestation_verify)), against the `cd.yml` workflow of `this-is-tobi/quorum`. That needs the GitHub CLI, which GitHub-hosted runners have.

| Input | Description | Default |
| --- | --- | --- |
| `quorum-version` | The quorum release to install, three numbers separated by dots, such as `0.21.0`. Empty installs the release this commit pins, checked by its SHA-256 | - |

| Output | Description |
| --- | --- |
| `quorum-version` | The quorum release that was installed |
| `target` | The target of the installed binary: `linux-x64`, `linux-arm64`, `darwin-x64` or `darwin-arm64` |

### `review`

Reviews the pull request, `base...head`, and keeps the result. The job must check out the base commit, with its history, and never the pull request's head. In order, the action:

1. checks the job: the event, the fork, the checkout and the key;
2. installs quorum;
3. runs quorum on the range, with the public view, after writing the settings' sources to the job summary;
4. reads the outcome from quorum's brief line, which goes to the job summary;
5. uploads the public view of the result as the artifact `quorum-result-<run attempt>`, kept for one day.

The action's conclusion is quorum's exit code, so the review job is the gate: green for `0`, and red for `1` (a finding at or above its profile's level), `2` (a configuration error), `3` (the provider failed), `4` (an incomplete review) and `130` (interrupted). Require it in branch protection: in form 1 it is the check `quorum / review`. It is skipped, with a notice, for an event other than `pull_request`, for a fork's pull request, and for a missing key. It fails for `pull_request_target` and for a head that is checked out.

| Input | Description | Default |
| --- | --- | --- |
| `api-key` | The model key. It reaches the review step alone, and nothing prints it | - |
| `voter-api-key` | The voter's model key, for a voter with a provider of its own | - |
| `preset` | quorum's provider preset, such as `ollama`, `lmstudio`, `llamacpp` or `vllm`. Empty leaves the provider to the config file or to quorum's defaults | - |
| `base-url` | The provider's base URL. Empty leaves it to the preset, the config file or quorum's defaults | - |
| `model` | The model's id. Empty leaves it to the config file or to quorum's defaults | - |
| `context-tokens` | The model's context window in tokens. Empty leaves it to the config file or to quorum's defaults | - |
| `voter-preset` | The voter's provider preset. Empty leaves the voter to the finder's provider | - |
| `voter-base-url` | The voter provider's base URL | - |
| `voter-model` | The voter model's id | - |
| `voter-context-tokens` | The voter model's context window in tokens | - |
| `config` | A config file of the base checkout, a path relative to the repository's root with no `..` in it. Empty names none | - |
| `profiles` | The profiles to run, separated by commas. Empty leaves quorum's default | - |
| `keyless` | `true` when the provider needs no key, so that an empty `api-key` is no reason to skip | `false` |
| `on-no-key` | What an empty `api-key` does, for a provider that needs one: `skip`, with a notice, or `fail` | `skip` |
| `timeout-minutes` | The review job's timeout in minutes. quorum's own deadline is 10 minutes less, 5 at least and 1440 at most, so that its result is written before the job stops | `45` |
| `quorum-version` | The quorum release to install, three numbers separated by dots, such as `0.21.0`. Empty installs the release this commit pins, checked by its SHA-256; any other release is checked by its build attestation, which needs the GitHub CLI | - |

| Output | Description |
| --- | --- |
| `result-id` | The id of the artifact that holds `quorum-result.json`, the public view. Empty when no result was written |
| `outcome` | What the review came to: `skipped`, `pass`, `findings`, `incomplete`, `interrupted` or `error` |
| `exit-code` | quorum's exit code. Empty when quorum wrote no brief line |
| `quorum-version` | The quorum release that was installed |

### `post`

Posts the review on the pull request, from the result that the `review` action kept. In order, the action:

1. checks the job: the event, the fork and `code-scanning`;
2. downloads the result by its artifact id, when `result-id` is not empty;
3. installs quorum, which must be the release the review ran;
4. runs `quorum post`, or `quorum post --no-result` when there is no id, with the inputs as its flags;
5. appends quorum's lines and the Markdown report to the job summary;
6. uploads the SARIF to code scanning, when `code-scanning` says so.

`quorum post` holds no model key, and refuses to run when one is in its environment. Every step is idempotent: a re-run of the job finishes a post that stopped, and does not post a comment again. The review's result lives one day: within a day, re-run the failed jobs; after that, re-run all jobs, which reviews again. The job's token posts as `github-actions[bot]`. A GitHub App's installation token posts as that App: give it as `github-token`, and set `author` to the App's `<slug>[bot]`. Form 1 passes neither.

| Input | Description | Default |
| --- | --- | --- |
| `result-id` | The id of the artifact that holds `quorum-result.json`, the `result-id` output of the `review` action. Empty posts a summary that says the head's review wrote no result | - |
| `comments` | What to post: `both`, the summary comment and the line comments; `summary`, the summary comment alone; or `lines`, the line comments alone | `both` |
| `comment-profiles` | Post line comments of these profiles only, separated by commas. Empty posts every profile's | - |
| `comment-confidence` | Post line comments at these confidences only, separated by commas: `high`, `medium`, `low` or `unreviewed`. Empty posts every confidence | - |
| `max-comments` | At most this many line and file comments per push, a whole number from 1 to 25. The others stay in the summary comment | `20` |
| `code-scanning` | Upload the SARIF to code scanning: `auto`, on a public repository only; `true`; or `false` | `auto` |
| `github-token` | The token that posts. A GitHub App's installation token posts as that App. It reaches the post step alone, and nothing prints it | `${{ github.token }}` |
| `author` | The login the token posts as: `github-actions[bot]` for the job's token, and the App's `<slug>[bot]` for an App's token | `github-actions[bot]` |
| `api-url` | The URL of the GitHub API. The default is the run's own, which on GitHub Enterprise Server is `https://<host>/api/v3`. The tests point it at a fake | `${{ github.api_url }}` |
| `quorum-version` | The quorum release to install, three numbers separated by dots, such as `0.21.0`. Empty installs the release this commit pins, checked by its SHA-256; any other release is checked by its build attestation, which needs the GitHub CLI | - |

The action has no output.

## What it posts

**One summary comment.** It is quorum's summary of the review, edited in place on each push, by `github-actions[bot]` or the App whose token posts. Its first line is the marker `<!-- quorum:summary:v1 -->`. It ends with a status block that says where each finding is:

```markdown
---
<sub>Posted for `<short>`: <n> line comment(s) in a review, <n> already posted on this pull request, <n> on its file, <n> in this summary alone.</sub>
```

`<short>` is the first seven digits of the head's commit.

**One review per push that has something new.** It is of the type "Commented", so it never approves and never requests changes, and it counts toward no required approval. Its body is one line:

```text
quorum: <n> finding(s) on lines of <short>. The summary comment lists every finding.
```

With `comments: lines` it ends `The run's job summary lists every finding.` instead. A push that adds nothing adds no review, and so no notification. The review holds the line comments, each on its line in "Files changed", with the level, the profile, the category and how the lenses voted. A finding about a file, about line 0 or about a line GitHub does not show gets a comment on its file. A finding with neither stays in the summary alone: its file is not in the pull request, GitHub refused its comment, or a filter or the cap left it out.

**When the review wrote no result,** because the review job ended before it did, the summary is replaced, so an old summary is never read as the new head's:

```markdown
<!-- quorum:summary:v1 -->
### quorum review

**No result for `<short>`:** the review ended before it wrote one, and the review job's log says why. A new push, or a re-run of the workflow, reviews the pull request again.
```

**Code scanning alerts,** when `code-scanning` is `true`, or `auto` on a public repository. Each placed finding is an alert of the category `quorum`, on the pull request's head. A user with write access dismisses one as a false positive, as with CodeQL.

**The job summaries.** The review job's says where each setting came from, and never its value, since the summary of a public repository is public. Two rows are the exception: the config file's path and the review deadline. The post job's holds quorum's lines in a text block, then the Markdown report:

```markdown
### quorum-action: review

quorum 0.21.0, linux-x64, its SHA-256 the Action's pin

| Setting | From |
| --- | --- |
| Provider | the preset input or the QUORUM_PRESET variable |
| Model, context size | set |
| Voter | the finder's provider |
| Profiles | quorum's default |
| Config file | none |
| Key | set |
| Review deadline | 35 minutes: the job's 45, less 10 |

quorum: findings: 1 kept (1 high), 1 unreviewed, 1 gap, 1 left out (1 secret), 1 flag; exit 1
```

The `post` step also writes one line to its log, which the post job's summary repeats:

```text
posted on <short>: <summary>, <n> line comment(s) in a review, <n> already posted, <n> on its file, <n> in the summary alone
```

`<summary>` is `the summary posted` or `the summary updated`. [Troubleshooting](#troubleshooting) lists its other lines.

**On a new push:**

| What | What happens |
| --- | --- |
| The summary comment | Edited in place: the new head's summary and status |
| A finding still found | Not posted again: its first comment stands, even when GitHub marks it outdated because its line changed. The summary shows its new line |
| A new finding | A line comment, in a new review |
| A finding no longer found | Its comment stays as it was, and it is no longer in the summary |
| A thread a person resolved | Its finding is never posted again |
| Code scanning | The new analysis replaces the pull request's last: an alert it no longer reports is closed by GitHub |

## Permissions

The workflow grants nothing at its top. Each job holds the least it needs:

| Job | Permissions | Holds |
| --- | --- | --- |
| `review` | `contents: read` | The model key, and no write permission |
| `post` | `actions: read`, `contents: read`, `pull-requests: write`, `security-events: write` | The job's token, and no key |

- **`contents: read`** lets the review job check out the base commit, and the post job's code scanning upload read the repository.
- **`pull-requests: write`** is the one permission for the summary comment, the review and the line comments. A review needs it, and it also creates and edits a comment on a pull request, so `issues: write` is not needed.
- **`security-events: write`** uploads the SARIF. A job of a reusable workflow cannot ask for a permission its caller did not grant, and a permission cannot depend on an input, so the post job always holds it. It does nothing for a repository without code scanning. In form 2, leave it out only with `code-scanning: false`.
- **`actions: read`** goes with `contents: read` for the same upload: on a private repository, `upload-sarif` reads the run and the repository.
- **The caller grants the union** on its one job, and the workflow's `permissions: {}` and each job's own block lower it, so the review job never holds a write permission.
- **The key and the token never meet.** `quorum post` refuses to run when a model key is in its environment, so a key added to the post job by mistake stops the post.

## Pinning and updates

A tag can be moved, and a commit cannot. Pin the workflow or the actions by commit, with the tag in a comment, as form 1 and form 2 do. That commit names everything that runs: the quorum release and the SHA-256 of each of its binaries (`quorum.pin`), the GitHub actions the Action uses, by commit, and the Action's own actions, which the workflow calls at the same commit.

Keep the pin current with Renovate or Dependabot. Renovate's `helpers:pinGitHubActionDigests` ([preset](https://docs.renovatebot.com/presets-helpers/)) pins each `uses:` to a commit and moves the pin with each release:

```json
{
  "extends": ["helpers:pinGitHubActionDigests"]
}
```

Dependabot's `github-actions` ecosystem ([guide](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/keeping-your-actions-up-to-date-with-dependabot)) does the same, in `.github/dependabot.yml`:

```yaml
version: 2
updates:
- package-ecosystem: github-actions
  directory: /
  schedule:
    interval: weekly
```

A release of quorum reaches the Action through a pull request that Renovate opens, and a release of the Action follows. So updating the Action updates quorum, and `quorum-version` is for a release you choose.

A version tag such as `v0.1.0` is an immutable release: GitHub keeps its tag and its assets as they were, and attests them. Before you trust a new version, check it ([verify release integrity](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)):

```bash
gh release verify v0.1.0 --repo this-is-tobi/quorum-action
```

`v0` and `v0.1` move with each release, for those who accept it.

## Troubleshooting

Each line below is written to the log of the step that ran. A value in angle brackets changes from run to run.

### The Action's lines

#### Installing quorum

| Line | What to do |
| --- | --- |
| `quorum-action runs on Linux and macOS runners, x64 or arm64.` | Run the job on a Linux or macOS runner of x64 or arm64 |
| `quorum-version must be three numbers separated by dots, such as 0.21.0.` | Write the version as `0.21.0`, with no `v`, or leave `quorum-version` empty |
| `quorum.pin is not one quorum-action writes.` | The pin was edited or damaged. Use the Action as released |
| `The quorum <version> binary for <target> could not be downloaded: nothing was installed.` | Check that quorum has a release of that version, then re-run the job |
| `The SHA-256 of the quorum binary could not be computed: install sha256sum or shasum.` | Install one of them on the runner |
| `The quorum binary's SHA-256 is not the one quorum.pin holds for <target>: nothing was installed.` | The download is not the binary this version pinned. Re-run the job. If it fails again, do not use the version, and report it privately: [SECURITY.md](./SECURITY.md) |
| `quorum-action needs the GitHub CLI to verify a quorum release it does not pin: install gh, or leave quorum-version empty.` | Install `gh` on the runner, or leave `quorum-version` empty to install the pinned release |
| `The quorum <version> binary for <target> has no build attestation of this-is-tobi/quorum's cd.yml: nothing was installed.` | `gh` found no attestation for that binary. Check that the version exists, or leave `quorum-version` empty |
| `quorum --version did not print quorum <version>: nothing was installed.` | The binary is not the release it was downloaded as. Re-run the job, and report it if it repeats |

#### The review job

| Line | What to do |
| --- | --- |
| `quorum-action does not run on pull_request_target, which gives a fork's code this repository's secrets.` | Trigger the workflow on `pull_request`. In form 2 the job fails. Form 1 skips this event at its job's `if`, before any step, so it writes no line |
| `quorum-action reviews pull requests; this run's event is <name>, so nothing was <reviewed or posted>.` | Trigger the workflow on `pull_request`. This is a notice, and the job skips. Form 1 skips these events at its job's `if` and writes no line |
| `quorum-action does not review a fork's pull request.` | A notice, and the job skips. Form 1 skips a fork's pull request at its job's `if` and writes no line. A fork's run gets no secret, so a maintainer reviews a fork's pull request from a clone of their own |
| `The review job must check out the base commit, github.event.pull_request.base.sha, and never the pull request's head.` | Check out with `ref: ${{ github.event.pull_request.base.sha }}`. The job fails |
| `No model key is set, so quorum did not review this pull request. Set the QUORUM_API_KEY secret, or keyless: true for a provider that needs none.` | Add the secret and pass it as `api-key`. A Dependabot pull request gets no Actions secret: add the key as a Dependabot secret too. The job skips with a notice, or fails with `on-no-key: fail` |
| `on-no-key takes skip or fail.` | Set `on-no-key` to `skip` or `fail` |
| `timeout-minutes takes a whole number of minutes.` | Set `timeout-minutes` to a whole number from 1 to 9999 |
| `timeout-minutes is <t>: quorum's deadline is <m> minutes, and the job may stop before the result is written; 15 or more leaves room for the post.` | A warning: the review runs on. Raise `timeout-minutes` to 15 or more |
| `config must be a path relative to the repository's root, with no .. in it.` | Name a file of the base checkout, such as `.github/quorum.yaml` |
| `config takes letters, digits, dots, dashes, underscores and slashes only.` | Rename the file, or use another path |

#### The post job

| Line | What to do |
| --- | --- |
| `code-scanning takes auto, true or false.` | Set `code-scanning` to one of them |
| `max-comments takes a whole number from 1 to 25.` | Set `max-comments` to a whole number from 1 to 25 |
| `The SARIF was not uploaded: code scanning on a private repository needs GitHub Code Security. Set code-scanning: true if it has it.` | A notice. Set `code-scanning: true` if the repository has GitHub Code Security, or `false` to say nothing of it |
| `The post's lines held a backtick, so they are in the step's log and not in this summary.` | Read the step's log. quorum's lines hold no backtick, so report it if you see this |

### `quorum post`'s lines

The Action runs `quorum post`, which writes its lines to stderr. Every line is fixed words and numbers, and none holds a word of GitHub's reply.

#### What it refuses

A refusal is one `Error:` line, exit `2`, before any request. It names a variable or a flag, and never a value.

| Line | What to do |
| --- | --- |
| `--comments takes both, summary or lines` | Set `comments` to `both`, `summary` or `lines` |
| `--comment-confidence takes high, medium, low or unreviewed` | Set `comment-confidence` to those words, separated by commas |
| `--comment-profile takes a profile id` | Set `comment-profiles` to profile ids, separated by commas |
| `--comment-profile names <id>, which is no profile of the result` | The review ran no profile of that id: name the profiles it ran, or leave `comment-profiles` empty |
| `--author takes a GitHub login` | Set `author` to a login: letters, digits and single hyphens, which may end in `[bot]` |
| `quorum post holds no model key, and <NAME> is set: move it to the review job` | Remove that variable from the post job and from the workflow's `env:`, and pass the key to the review job alone |
| `GITHUB_TOKEN is not set: quorum post posts with the token given there` | `github-token` is empty: leave its default, or give a token |
| `<VARIABLE> must be an https URL, or http to 127.0.0.1, ::1 or localhost` | Set `api-url` to an `https` URL. `<VARIABLE>` is `QUORUM_GITHUB_API_URL`, which `api-url` sets |
| `the result names no commit, so it is no review of this pull request's head` | `result-id` names the result of a `--diff` review, which names no commit. Pass the `result-id` of this run's review |
| `the result is of another commit than this pull request's head` | `result-id` names the result of another push's review. Pass the `result-id` output of the review job of the same run |
| `Error: the result was written by another release of quorum: render it with the release that wrote it` | The review and the post ran different quorum releases. Give both the same `quorum-version`, or pin both actions to the same commit |
| `Error: the result is not one quorum writes, at <path>` | The artifact is not a result of quorum's. Pass the `result-id` output of the review job |

`quorum post` has other refusals that the Action does not meet. The Action builds the flags itself, so it never prints `--max-comments takes a whole number from 1 to 25`, `quorum post writes markdown or sarif with --output`, `--no-result takes no result file`, `--output needs a result: --no-result writes no report` or `quorum post needs a result file, or --no-result`. It skips another event and a fork before `quorum post` runs, so it never prints `quorum post runs on a pull_request event, and this run's event is <name>` or `the pull request comes from a fork, and quorum post does not post on one`. The runner sets the repository and the event file, which the lines `GITHUB_REPOSITORY is not set, or is not owner/name`, `GITHUB_EVENT_PATH is not set, or names no file quorum post can read`, `the event file is not a pull request event quorum post reads` and `the event is of another repository than GITHUB_REPOSITORY` name. `QUORUM_POST_TIMEOUT_MS`, the deadline variable, is not one the Action sets. If you meet one of these in the Action, report it.

#### What it prints

| Line | Exit | What to do |
| --- | --- | --- |
| `posted on <short>: <summary>, <n> line comment(s) in a review, <n> already posted, <n> on its file, <n> in the summary alone` | `0` | Nothing: the review is posted. `<summary>` is `the summary posted` or `the summary updated`, and is absent with `comments: lines` |
| `posted on <short>: the summary says the review wrote no result` | `0` | The review job ended before it wrote a result: read its log |
| `<n> other summary comment(s) of <author> left as they are` | as the run | The author has more than one summary comment, and only the oldest was edited. Delete the others |
| `the token posts as another login than --author, so the next run cannot find what this one posted: set --author to the token's login` | `3` | Set `author` to the token's login, `<slug>[bot]` for an App. The post went to its end, and the next run would post again |
| `the pull request is closed: nothing was posted` | `0` | Nothing |
| `the pull request has moved past <short>: nothing was posted` | `0` | Nothing: a newer push has its own review |
| `GitHub's rate limit: waiting <duration>, then try <k> of 5` | none | Nothing: it waits as GitHub says |
| `GitHub failed (<code>): trying again in <duration>, try <k> of 4` | none | Nothing: it tries again |
| `too many <issue comments, review comments or files> to read (over 50 pages): nothing was posted` | `3` | `quorum post` reads at most 50 pages of 100, and stops before it posts anything. A pull request with more cannot be posted on |
| `quorum post stopped at the <step> (<code>): <hint>` | `3` | See below. What was posted stands, and a re-run finishes the post, within a day of the review |
| `posted on <short> before the stop: <n> line comment(s) in a review, <n> on its file` | `3` | The lines posted before the stop. They stand, and the re-run does not post them again |
| `interrupted` | `130` | The run was cancelled, as a new push does. A re-run finishes the post, within a day of the review |

#### Why it stops

`<step>` is one of `pull request read`, `issue comments read`, `review comments read`, `files read`, `review`, `review comment`, `file comment` or `summary comment`. Re-run the failed jobs: every step is idempotent, so the re-run finishes the post. The review's result lives one day: within a day, re-run the failed jobs; after that, re-run all jobs, which reviews again.

| Code | Hint | What to do |
| --- | --- | --- |
| `http 401` | `the token was refused: check the token given as GITHUB_TOKEN` | Check `github-token`: the default is the job's token |
| `http 403` | `the token may not do this: the post job needs pull-requests: write, and GitHub refuses a comment on a locked conversation` | Grant `pull-requests: write` to the post job, and to the calling job in form 1. A locked conversation takes no comment |
| `http 404`, `http 410` | `not found: check GITHUB_REPOSITORY, and that the token reads its pull requests` | Check the token reads the repository's pull requests |
| `http 422` | `GitHub did not take it as sent` | Re-run. If it repeats, report it with the line |
| `http 3xx` | `a redirect, which quorum post does not follow: check the API URL` | Set `api-url` to the URL the API answers on |
| any other `http <status>` | `GitHub failed: a re-run finishes the post` | Re-run |
| `network` | `GitHub was not reached: a re-run finishes the post` | Re-run |
| `timeout` | `GitHub did not answer within a request's 60 seconds: a re-run finishes the post` | Re-run |
| `deadline` | `quorum post's deadline of <duration> passed: a re-run finishes the post` | Re-run |
| `rate-limited` | `GitHub's rate limit lasted past four waits, or past the deadline: a re-run finishes the post` | Wait for the limit to reset, then re-run |
| `unreadable` | `GitHub's reply is not one quorum post reads` | Re-run. If it repeats, report it |
| `link` | `a page link left the API's origin, so quorum post stopped reading` | Check `api-url`. If it is right, report it |

## Limits

- **A fingerprint can change.** quorum names a finding by a fingerprint that includes its rank among the findings that share its hash. A finding whose fingerprint's rank changes between pushes, because a finding with the same hash came or went, is posted again. The summary and the gate are unaffected.
- **`max-comments` is 1 to 25, 20 by default.** GitHub answered a review of 50 line comments only after its time limit, though it posted it, and refused one of 100 as too much content at once, so 25 is the most that `quorum post` sends in one review, and 20 leaves room. A finding the cap leaves out stays in the summary comment.
- **Code scanning on a private repository** needs GitHub Code Security. With `code-scanning: auto`, a private repository gets a notice and no upload. Set `code-scanning: true` if it has Code Security. The post job has no checkout, so no line hash is computed: an alert whose line moves on a later push can open beside the old one.
- **A short `timeout-minutes`.** quorum's review deadline is the job's `timeout-minutes` less 10 minutes, and 5 minutes at least. Under 15, the Action warns: `timeout-minutes is <t>: quorum's deadline is <m> minutes, and the job may stop before the result is written; 15 or more leaves room for the post.` It warns and never refuses, since a long run is normal.
- **Form 1 needs `$/`,** GitHub's syntax for an action of the workflow's own repository, at the commit the workflow runs ([changelog](https://blog.github.com/changelog/2026-07-30-reference-same-repository-actions-with-self-repository-syntax/)). It needs runner 2.336.0 or newer, which GitHub-hosted runners have and a self-hosted runner may not. It is not available on GitHub Enterprise Server ([workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)). Form 2 needs neither.
- **Form 1 has not yet run from another repository.** The Action's own CI runs the actions directly, and never calls the reusable workflow. GitHub documents that `$/` in a called workflow resolves to the called workflow's repository, and says nothing of whether a called workflow reads the caller's variables. The first use from another repository confirms that `$/` resolves there, that the actions find the scripts beside them, and that the variables are read. Under GitHub's SHA-pinning policy, form 1 is untested: use form 2.
- **A skipped review is a green check.** A required check passes on a skip. Only the skip for a missing key (unless `on-no-key: fail`) writes a notice in the run. In form 1, a draft, a fork's pull request and any event but `pull_request` (`pull_request_target` included) skip both jobs at their `if`, before any step, so they show as skipped with no notice. In form 2, the actions skip another event and a fork with a notice, and fail on `pull_request_target`; the `if` of the example's `review` job skips a draft and a fork's pull request before them, with no notice.
- **Call `review.yml` once per workflow.** Two calls in one workflow would upload their results under the same artifact name, `quorum-result-<run attempt>`, so the second upload fails, and both posts would edit the one summary comment. The same goes for two `review` actions in one workflow.
- **A compromised quorum release that quorum built passes the pin.** The build attestation proves where a quorum binary was built, not that it is safe: a release that quorum's own `cd.yml` built and attested passes the pin, even if it was compromised. Renovate proposes each quorum release at once, with no minimum age, and the maintainer's merge of that pull request is the one review of the release before it reaches `v0`.
- **A model's words can be wrong with confidence.** The comment says how the lenses voted, and the review job's exit code, not the comment, is the gate.

## Contributing

Contributions are welcome! If you have a feature or bugfix to propose, please create an issue or submit a pull request. Commits follow Conventional Commits, and the hooks check them. To report a vulnerability, see [SECURITY.md](./SECURITY.md).

### The checks

A pull request runs these, and each runs locally:

```bash
mise install --locked
mise x -- bun install --frozen-lockfile
mise x -- bun run lint
mise x -- bun test
mise x -- find scripts tests -name '*.sh' -exec shellcheck {} +
mise x -- actionlint
mise x -- zizmor --offline .
```

CI also checks each pinned quorum binary against its SHA-256 and its build attestation, with `scripts/pin.sh check`, which needs the GitHub CLI and a token in `GH_TOKEN`.

### The self-test

The self-test is a job of `tests.yml`. It runs the `post` action on the pull request itself, twice, against a review that finds nothing, and checks that one summary comment was edited in place. Every pull request of the repository gets the self-test's summary comment, Renovate's and release-please's included. A fork's pull request skips the self-test.

A fork's pull request also skips the `review`, `review-skips`, `post` and `post-refusals` jobs of `tests.yml`, so no code from outside the repository runs in them. A skipped job on a fork's pull request is not a fault.

## Links

- [quorum](https://github.com/this-is-tobi/quorum)
- [quorum post](https://github.com/this-is-tobi/quorum/blob/main/docs/20-using/10-cli.md#quorum-post)
