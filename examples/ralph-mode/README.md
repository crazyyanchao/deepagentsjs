# Ralph Mode (TypeScript)

This example implements a TypeScript version of the Python Ralph mode pattern for `deepagents`.

Ralph mode is an autonomous loop where:

- each iteration starts with **fresh conversational context**
- the agent keeps working in the **same filesystem workspace**
- the filesystem and optional git history act as memory

That means the agent does not rely on long message history. Instead, it inspects files from previous iterations and keeps building.

## How it works

On each loop, the script:

1. creates or reuses a workspace directory
2. invokes a `deepagents` agent with a fresh `HumanMessage`
3. lets the agent inspect and modify files in that workspace
4. repeats until the iteration limit is reached or you stop it manually

The implementation uses:

- `createDeepAgent(...)`
- `LocalShellBackend`
- a loop in `examples/ralph-mode/ralph-mode.ts`

## Usage

From the repo root, build `deepagents` first so the workspace package has a `dist/` entrypoint:

```bash
pnpm --filter deepagents build
```

Then run:

```bash
pnpm exec tsx examples/ralph-mode/ralph-mode.ts "Build a TypeScript CLI app. Use git."
```

With an iteration limit:

```bash
pnpm exec tsx examples/ralph-mode/ralph-mode.ts "Build a REST API" --iterations 5
```

With a specific model:

```bash
pnpm exec tsx examples/ralph-mode/ralph-mode.ts "Create a coding assistant" --model claude-sonnet-4-5
```

Reuse a persistent workspace:

```bash
pnpm exec tsx examples/ralph-mode/ralph-mode.ts "Build a docs site" --workdir ./tmp/ralph-docs
```

## Notes

- `--iterations 0` means unlimited looping until you stop it.
- The workspace persists across iterations, but message history does not.
- The example uses `LocalShellBackend`, so the agent can read/write files and execute local shell commands in the workspace.
- Use `pnpm exec tsx ...` instead of `pnpm tsx ...` in this repo layout.
- In this monorepo, `deepagents` resolves to `libs/deepagents/dist`, so you must build that package before running examples.
- For best results, use a model and environment variables that match your provider setup.