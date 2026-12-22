# llm-eval-gate

[![test](https://github.com/eldarski/llm-eval-gate/actions/workflows/test.yml/badge.svg)](https://github.com/eldarski/llm-eval-gate/actions/workflows/test.yml)

A GitHub Action that runs an LLM eval on every pull request, and blocks the merge when quality, latency or cost
gets worse **by more than run-to-run noise**.

## The problem

Ask a model the same questions twice and the score changes, even when nothing else did. A rule such as "block if the
pass rate drops by more than 2 points" then blocks good pull requests, and people learn to ignore it.

This is a real report for two **identical** versions of the example in this repository:

| Metric | Base | This branch | Result |
|---|---:|---:|---|
| Pass rate | 97.3% | 94.7% | ok, within noise (noise alone does this 34% of the time) |

And this is the report after one line was removed from the prompt
([see it live in the demo pull request](https://github.com/eldarski/llm-eval-gate/pull/1)):

| Metric | Base | This branch | Result |
|---|---:|---:|---|
| Pass rate | 98.7% | 73.3% | **over the absolute limit, worse than the base** (noise alone does this less than 0.1% of the time) |

| Case | Base | This branch | First failure on this branch |
|---|---:|---:|---|
| `refund-after-crash` | 5/5 | 0/5 | `expected "billing", got "bug"` |
| `refund-export-error` | 5/5 | 1/5 | `expected "billing", got "bug"` |

## How it decides

1. It runs every case several times on **both** versions, in the same job and alternating, so a slow minute at the
   provider affects both. Each version uses its own prompt, model and code. The cases and checks come from the branch.
2. A metric is a problem only if it is worse than you allow **and** noise alone would rarely do that.
   The second part is a permutation test: it shuffles the "base" and "branch" labels inside each case 10,000 times and
   counts how often the difference is as large as the real one. It needs no assumption about the distribution, so the
   same test works for a pass rate, a skewed latency and a p95.
3. The compared metrics share one false-alarm rate (Bonferroni), 5% by default. Three metrics do not mean three times
   the false alarms.

### How often is it wrong?

Measured on simulated evals where cases differ in difficulty and speed, with all three metrics compared:

| Real drop in pass rate | 20 cases × 5 runs | 50 cases × 10 runs |
|---|---:|---:|
| none (a false alarm) | 4.6% blocked | 5.0% blocked |
| 5 points | 12.5% blocked | 65% blocked |
| 10 points | 31.5% blocked | 100% blocked |
| 20 points | 90% blocked | not measured |

For comparison, the rule "block if 2 points lower" blocked an **unchanged** version 25% of the time with 20 × 5.

**So a small eval catches only large regressions.** A pass means "no clear regression", not "no regression". Add cases
first, then runs, and set `pass_rate.min` as a floor that needs no comparison.

## Use it

`eval-gate.yml` in your repository:

```yaml
target:
  provider: anthropic
  model: claude-haiku-5-5
  prompt: prompts/classify.txt          # a template with {{variables}}
  max_tokens: 2000
  params: { output_config: { effort: low } }
  price: { input: 0.10, output: 0.50 }  # USD per million tokens; check the current price

judge:                                  # only for judge checks
  provider: anthropic
  model: claude-sonnet-5-6

runs: 5

gate:
  false_alarm_rate: 0.05
  pass_rate: { min: 0.9, max_drop: 0.02 }
  p95_latency_ms: { max: 5000, max_increase: 0.25 }
  mean_cost_usd: { max_increase: 0.25 }

cases:
  - id: refund-after-crash
    vars: { ticket: "The app crashed. I want a refund." }
    checks:
      - { type: exact, value: billing }
  - id: polite-reply
    vars: { ticket: "This is useless!" }
    checks:
      - { type: judge, rubric: "The reply stays polite and offers a next step." }
```

`.github/workflows/eval.yml`:

```yaml
on: pull_request
permissions:
  contents: read
  pull-requests: write                  # for the report comment
jobs:
  eval:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/checkout@v7
        with:
          ref: ${{ github.event.pull_request.base.sha }}
          path: base
      - uses: eldarski/llm-eval-gate@v0
        with: { base-dir: base }
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

To block the merge, make the job a required check.

**Checks:** `exact` (`ignore_case`), `regex`, `json_schema`, `judge`. A run passes when all checks of its case pass.

**Any other model or a whole application:** use `provider: command`. The program gets `{"prompt", "vars"}` as JSON on
stdin and prints `{"text", "input_tokens", "output_tokens", "latency_ms"}`; only `text` is required. It runs in the
checkout of its own version, so it can test your code and not only your prompt.
See [`example/fake-model.mjs`](example/fake-model.mjs).

**On your machine:** `git worktree add ../base main && node dist/index.cjs --base ../base`

| Exit code | Meaning |
|---|---|
| 0 | Passed |
| 1 | Blocked |
| 2 | No verdict: the config is wrong or a model could not be called. An outage is never reported as a regression. |

## Good to know

- **Cost:** a pull request makes `2 × cases × runs` calls, plus the judge calls. The judge is not part of the cost metric.
- **Secrets:** GitHub gives no secrets to pull requests from forks, so the eval cannot run there. Do not work around this
  with `pull_request_target`: it would run a stranger's code with your key.
- **Public repositories:** the report shows parts of model answers. Do not put private data in the cases.
- **The judge is a model too.** Test it on answers you have graded yourself before you trust it.
- **Refusals** count as failed answers. There is no fallback to another model, because that would hide the change.

## Development

```bash
pnpm install
pnpm test        # needs no API key
pnpm build       # dist/ is committed, because GitHub runs actions from the repository
```

Node 24. The statistics are in [`src/stats.ts`](src/stats.ts) and the decision is in [`src/gate.ts`](src/gate.ts).

## License

MIT
