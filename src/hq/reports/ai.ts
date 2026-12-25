import Anthropic from '@anthropic-ai/sdk';
import type { ReportData } from './report';

export const HQ_MODEL = process.env.HQ_AI_MODEL?.trim() || 'claude-opus-5-6';
export const aiReady = () => !!process.env.ANTHROPIC_API_KEY?.trim() && process.env.HQ_AI !== 'off';

const GROUND = `Use only the JSON you are given. Never add a number, cause or event that is not in it. If something is null, missing or "Not connected", say it is not available. Write in plain business English, or in Arabic when the input is Arabic.`;

/** One plain completion. Null when AI is off or fails: callers always have a non-AI path. */
export async function complete(system: string, input: unknown, maxTokens = 4000): Promise<string | null> {
  if (!aiReady()) return null;
  try {
    const client = new Anthropic({ timeout: 45_000, maxRetries: 1 });
    const r = await client.beta.messages.create({
      model: HQ_MODEL, max_tokens: maxTokens, output_config: { effort: 'low' }, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      system: `${system}\n\n${GROUND}`, messages: [{ role: 'user', content: JSON.stringify(input) }],
    });
    if (r.stop_reason !== 'end_turn') return null;
    return r.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim() || null;
  } catch (err) {
    console.warn('[hq] AI skipped:', err instanceof Anthropic.APIError ? `${err.status ?? 'network'} ${err.name}` : 'unexpected error');
    return null;
  }
}

export const narrate = (d: ReportData) =>
  complete('You brief the owner of a Saudi e-commerce and content company. Write 3 to 5 sentences: what changed, what needs attention first, and why. No headings, no lists.', {
    ...d, issues: d.issues.map((i) => ({ title: i.title.replace(/ from .*$/, ''), priority: i.priority })), // customer names stay out of the prompt
  });
