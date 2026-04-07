import "dotenv/config";
import fs from "node:fs/promises";
import type { Dirent } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { ChatAnthropic } from "@langchain/anthropic";
import { HumanMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";

import { createDeepAgent, LocalShellBackend } from "deepagents";

type CliOptions = {
  task: string;
  iterations: number;
  model?: string;
  workdir?: string;
};

const RALPH_SYSTEM_PROMPT = `You are running in Ralph mode: an autonomous looping workflow.

Each invocation starts with fresh conversational context, but the filesystem persists across iterations.
Treat the filesystem as your memory and work log.

On every iteration:
- First inspect what already exists before making changes
- Continue from the current state of the workspace
- Make concrete progress, not just plans
- Prefer writing progress into files so the next iteration can pick up where you left off
- If git is useful for tracking progress and available in the workspace, feel free to use it

You have access to local filesystem tools and shell execution.
Stay focused on the user's task and leave useful artifacts in the workspace.`;

function parseArgs(argv: string[]): CliOptions {
  if (argv.length === 0) {
    printUsageAndExit("Missing required task.");
  }

  const args = [...argv];
  let task: string | undefined;
  let iterations = 0;
  let model: string | undefined;
  let workdir: string | undefined;

  while (args.length > 0) {
    const current = args.shift();

    if (!current) {
      continue;
    }

    if (!current.startsWith("--") && task == null) {
      task = current;
      continue;
    }

    switch (current) {
      case "--iterations": {
        const value = args.shift();
        if (value == null) {
          printUsageAndExit("--iterations requires a numeric value.");
        }
        const parsed = Number.parseInt(value, 10);
        if (Number.isNaN(parsed) || parsed < 0) {
          printUsageAndExit("--iterations must be a non-negative integer.");
        }
        iterations = parsed;
        break;
      }
      case "--model": {
        model = args.shift();
        if (model == null || model.length === 0) {
          printUsageAndExit("--model requires a value.");
        }
        break;
      }
      case "--workdir": {
        workdir = args.shift();
        if (workdir == null || workdir.length === 0) {
          printUsageAndExit("--workdir requires a path.");
        }
        break;
      }
      case "--help":
      case "-h": {
        printUsageAndExit();
        break;
      }
      default: {
        printUsageAndExit(`Unknown argument: ${current}`);
      }
    }
  }

  if (task == null || task.length === 0) {
    printUsageAndExit("Missing required task.");
  }

  return { task, iterations, model, workdir };
}

function printUsageAndExit(error?: string): never {
  if (error != null) {
    console.error(`Error: ${error}\n`);
  }

  console.log(`Ralph Mode - Autonomous looping for DeepAgents (TypeScript)

Usage:
  pnpm exec tsx examples/ralph-mode/ralph-mode.ts "Build a Python course. Use git."
  pnpm exec tsx examples/ralph-mode/ralph-mode.ts "Build a REST API" --iterations 5
  pnpm exec tsx examples/ralph-mode/ralph-mode.ts "Create a CLI tool" --model claude-sonnet-4-5
  pnpm exec tsx examples/ralph-mode/ralph-mode.ts "Build a Node app" --workdir ./tmp/ralph

Options:
  --iterations <n>  Max iterations (0 = unlimited, default: 0)
  --model <name>    Model to use (supports claude* or anthropic:* and gpt* or openai:*)
  --workdir <path>  Reuse or create a specific working directory
  --help            Show this message
`);

  process.exit(error == null ? 0 : 1);

  throw new Error("Unreachable");
}

function createModel(modelName?: string) {
  if (modelName == null || modelName.length === 0) {
    return new ChatAnthropic({
      model: "claude-sonnet-4-5",
      temperature: 0,
    });
  }

  const normalized = modelName.toLowerCase();

  if (normalized.startsWith("openai:")) {
    return new ChatOpenAI({
      model: modelName.slice("openai:".length),
      temperature: 0,
    });
  }

  if (normalized.startsWith("anthropic:")) {
    return new ChatAnthropic({
      model: modelName.slice("anthropic:".length),
      temperature: 0,
    });
  }

  if (normalized.startsWith("gpt") || normalized.startsWith("o")) {
    return new ChatOpenAI({ model: modelName, temperature: 0 });
  }

  return new ChatAnthropic({ model: modelName, temperature: 0 });
}

async function ensureWorkdir(input?: string): Promise<string> {
  if (input != null && input.length > 0) {
    const resolved = path.resolve(input);
    await fs.mkdir(resolved, { recursive: true });
    return resolved;
  }

  return await fs.mkdtemp(path.join(os.tmpdir(), "ralph-"));
}

function createIterationPrompt(task: string, iteration: number, maxIterations: number) {
  const iterDisplay = maxIterations > 0 ? `${iteration}/${maxIterations}` : `${iteration}`;

  return `## Iteration ${iterDisplay}

Your previous work is in the filesystem. Check what exists and keep building.

TASK:
${task}

Make progress. You'll be called again.`;
}

class RalphInterruptedError extends Error {
  constructor() {
    super("Ralph loop interrupted by user.");
    this.name = "RalphInterruptedError";
  }
}

function isAbortLikeError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return (
    error instanceof RalphInterruptedError ||
    error.name === "AbortError" ||
    error.name === "ExitPromptError" ||
    /abort|interrupted|cancelled|canceled/i.test(error.message)
  );
}

async function listFilesRecursively(rootDir: string): Promise<string[]> {
  const results: string[] = [];

  async function walk(currentDir: string) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    entries.sort((a: Dirent, b: Dirent) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const absolutePath = path.join(currentDir, entry.name);
      const relativePath = path.relative(rootDir, absolutePath).replaceAll("\\", "/");

      if (relativePath.includes(".git")) {
        continue;
      }

      if (entry.isDirectory()) {
        await walk(absolutePath);
        continue;
      }

      if (entry.isFile()) {
        results.push(relativePath);
      }
    }
  }

  await walk(rootDir);
  return results;
}

function getLastText(result: { messages?: Array<{ content: unknown }> }): string {
  const last = result.messages?.[result.messages.length - 1];
  const content = last?.content;

  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }
        if (item && typeof item === "object" && "text" in item) {
          const text = (item as { text?: unknown }).text;
          return typeof text === "string" ? text : JSON.stringify(item, null, 2);
        }
        return JSON.stringify(item, null, 2);
      })
      .join("\n");
  }

  return JSON.stringify(content, null, 2);
}

async function ralph({ task, iterations, model, workdir }: CliOptions) {
  const resolvedWorkdir = await ensureWorkdir(workdir);
  const selectedModel = createModel(model);

  const backend = await LocalShellBackend.create({
    rootDir: resolvedWorkdir,
    virtualMode: false,
    inheritEnv: true,
    timeout: 60,
  });

  // Match the Python Ralph pattern more closely:
  // each iteration gets fresh agent context while reusing the same workspace.
  const createRalphAgent = () =>
    createDeepAgent({
      model: selectedModel,
      backend,
      systemPrompt: RALPH_SYSTEM_PROMPT,
      name: "ralph-mode",
    });

  console.log("\nRalph Mode (TypeScript)");
  console.log(`Task: ${task}`);
  console.log(
    `Iterations: ${iterations === 0 ? "unlimited (Ctrl+C to stop)" : iterations}`,
  );
  console.log(`Working directory: ${resolvedWorkdir}\n`);

  let iteration = 1;
  let completedIterations = 0;

  let interrupted = false;

  const stopHandler = () => {
    interrupted = true;
    console.log("\nInterrupt received. Stopping after the current iteration...");
  };

  process.once("SIGINT", stopHandler);

  try {
    while (iterations === 0 || iteration <= iterations) {
      console.log("=".repeat(60));
      console.log(`RALPH ITERATION ${iteration}`);
      console.log("=".repeat(60));

      const prompt = createIterationPrompt(task, iteration, iterations);
      const agent = createRalphAgent();
      const result = await agent.invoke(
        {
          messages: [new HumanMessage(prompt)],
        },
        {
          recursionLimit: 1_000,
        },
      );

      const summary = getLastText(result).trim();
      if (summary.length > 0) {
        const preview = summary.length > 600 ? `${summary.slice(0, 600)}...` : summary;
        console.log(`\nAgent summary:\n${preview}\n`);
      }

      completedIterations += 1;

      if (interrupted) {
        throw new RalphInterruptedError();
      }

      iteration += 1;

      if (iterations === 0 || iteration <= iterations) {
        console.log(`...continuing to iteration ${iteration}\n`);
      }
    }
  } catch (error) {
    if (!isAbortLikeError(error)) {
      throw error;
    }
  } finally {
    process.removeListener("SIGINT", stopHandler);

    console.log(`\nStopped after ${completedIterations} iteration(s).`);
    console.log(`\nFiles created in ${resolvedWorkdir}:`);
    const files = await listFilesRecursively(resolvedWorkdir);

    if (files.length === 0) {
      console.log("  (no files created)");
    } else {
      for (const file of files) {
        console.log(`  ${file}`);
      }
    }

    await backend.close();
  }
}

const options = parseArgs(process.argv.slice(2));

try {
  await ralph(options);
} catch (error) {
  if (error instanceof Error) {
    console.error(`Ralph mode failed: ${error.message}`);
  } else {
    console.error("Ralph mode failed with an unknown error.");
  }
  process.exit(1);
}