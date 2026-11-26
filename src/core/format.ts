/** Plain-text/markdown formatting of findings, shared by the editor hover (and any future CLI). */
import { HEAT_EMOJI, HEAT_LABEL, formatNumber } from './heat';
import type { Finding } from './types';

/**
 * 🔴 **Very bad at 1,000 msgs** — `unbounded-fanout`
 * Unbounded fan-out: ~1,000 concurrent requests vs ~100 rps limit.
 *
 * **Why:** <explanation>
 *
 * 10 → 🔵 · 100 → 🟠 · 1,000 → 🔴 · 10,000 → 🔴
 */
export function formatFindingMarkdown(f: Finding, load: number): string {
  const head = `${HEAT_EMOJI[f.heat]} **${HEAT_LABEL[f.heat]} at ${formatNumber(load)} msgs** — \`${f.ruleId}\``;
  const ladder = f.ladder.map((s) => `${formatNumber(s.load)} → ${HEAT_EMOJI[s.heat]}`).join(' · ');
  return `${head}  \n${f.message}\n\n**Why:** ${f.explanation}\n\n${ladder}`;
}
