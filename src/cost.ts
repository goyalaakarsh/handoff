/**
 * Estimated USD cost helper per 1M tokens (approximate list pricing).
 * Cached input reads are billed at ~10% of standard input rate.
 */
interface PricePerMillion {
  input: number;
  output: number;
}

const DEFAULT_PRICE: PricePerMillion = { input: 2.0, output: 8.0 };

function lookupPrice(model?: string): PricePerMillion {
  const m = (model || "").toLowerCase();
  if (!m || m === "default") return DEFAULT_PRICE;
  if (m.includes("opus")) return { input: 15.0, output: 75.0 };
  if (m.includes("sonnet")) return { input: 3.0, output: 15.0 };
  if (m.includes("haiku")) return { input: 0.8, output: 4.0 };
  if (m.includes("flash") || m.includes("mini") || m.includes("nano")) return { input: 0.3, output: 1.2 };
  if (m.includes("codex") || m.includes("gpt-5")) return { input: 2.5, output: 10.0 };
  if (m.includes("gemini")) return { input: 1.25, output: 5.0 };
  if (m.includes("deepseek")) return { input: 0.55, output: 2.19 };
  return DEFAULT_PRICE;
}

export function estimateCostUsd(
  model: string | undefined,
  inputTokens: number,
  outputTokens: number,
  cachedTokens = 0
): number {
  const price = lookupPrice(model);
  const uncachedIn = Math.max(0, inputTokens - cachedTokens);
  const inCost = (uncachedIn / 1_000_000) * price.input;
  const cachedCost = (cachedTokens / 1_000_000) * (price.input * 0.1);
  const outCost = (outputTokens / 1_000_000) * price.output;
  return inCost + cachedCost + outCost;
}

export function formatUsd(usd: number): string {
  if (usd <= 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}
