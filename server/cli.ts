import { createInterface } from 'node:readline/promises';

/**
 * Reads one trimmed answer from the terminal. Returns `undefined` when stdin is
 * not interactive, so scripted runs never block or silently confirm.
 */
export async function ask(question: string): Promise<string | undefined> {
  if (!process.stdin.isTTY) return undefined;
  const line = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await line.question(question)).trim();
  } finally {
    line.close();
  }
}

/** Destructive-action confirmation shared by the CLI commands. */
export async function confirm(prompt: string): Promise<boolean> {
  const answer = await ask(`${prompt} Введите yes: `);
  return answer !== undefined && /^yes$/i.test(answer);
}
