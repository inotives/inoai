# IP-0001 tasks

Plan: [README.md](README.md)

Statuses: `todo`, `doing`, `done`, `blocked`. A task can start when every task
in `depends_on` is `done`. `review` is `task` when the plan's Risk and review
section names the task, otherwise `feature`.

## T-0001: Example task

- status: todo
- depends_on: []
- review: task — sets the pattern later tasks copy
- files: `src/example.py`, `tests/test_example.py`

What this task delivers, and what it leaves out if that is not obvious.

Done when:

- [ ] An observable, verifiable outcome.

## T-0002: Second example task

- status: todo
- depends_on: [T-0001]
- review: feature
- files: `src/other.py`

What this task delivers.

Done when:

- [ ] An observable, verifiable outcome.
