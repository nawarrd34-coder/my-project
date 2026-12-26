import Anthropic from '@anthropic-ai/sdk';
import { putSetting } from '../core/settings';
import { currentCompany } from '../db/client';
import { FIRST, workspaceOf } from '../workspace';
import type { ReportData } from './report';

export const HQ_MODEL = process.env.HQ_AI_MODEL?.trim() || 'claude-opus-5-6';
export const aiReady = () => !!process.env.ANTHROPIC_API_KEY?.trim() && process.env.HQ_AI !== 'off';

const GROUND = `Use only the JSON you are given. Never add a number, cause or event that is not in it. If something is null, missing or "Not connected", say it is not available. Write in plain business English, or in Arabic when the input is Arabic.`;

export interface AiHealth { ok: boolean; at: string; error: string | null }
const reason = (err: unknown) => (err instanceof Anthropic.APIError ? `${err.status ?? 'No answer'}: ${((err.error as { error?: { message?: string } } | undefined)?.error?.message ?? err.message).slice(0, 240)}` : err instanceof Error ? err.message.slice(0, 240) : 'Unexpected error');
/** Remembers how the last call went, so Settings can show a key that stopped working instead of staying silent. */
export async function noteAi(err: unknown = null): Promise<string | null> {
  const error = err === null ? null : reason(err);
  if (error) console.warn('[hq] AI skipped:', error);
  await putSetting(workspaceOf(currentCompany() ?? FIRST, 'live'), 'ai', { ok: !error, at: new Date().toISOString(), error } satisfies AiHealth).catch(() => {});
  return error;
}

/** One plain completion. Null when AI is off or fails: callers always have a non-AI path. */
export async function complete(system: string, input: unknown, maxTokens = 4000): Promise<string | null> {
  if (!aiReady()) return null;
  try { return await call(system, input, maxTokens); } catch (err) { await noteAi(err); return null; }
}
async function call(system: string, input: unknown, maxTokens: number): Promise<string | null> {
  const client = new Anthropic({ timeout: 45_000, maxRetries: 1 });
  const r = await client.beta.messages.create({
    model: HQ_MODEL, max_tokens: maxTokens, output_config: { effort: 'low' }, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    system: `${system}\n\n${GROUND}`, messages: [{ role: 'user', content: JSON.stringify(input) }],
  });
  const text = r.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim();
  if (r.stop_reason !== 'end_turn' || !text) throw new Error(`The answer was not usable (stopped with ${r.stop_reason ?? 'no reason'}).`);
  await noteAi();
  return text;
}
/** One very small request, to prove the key, the model and the network. Returns the problem, or null. */
export async function testAi(): Promise<string | null> {
  if (!aiReady()) return 'ANTHROPIC_API_KEY is not set on the server, or HQ_AI is off.';
  try { await call('Reply with the single word ready.', { check: true }, 1000); return null; } catch (err) { return noteAi(err); }
}

export const narrate = (d: ReportData) =>
  complete('You brief the owner of a company. Write 3 to 5 sentences: what changed, what needs attention first, and why. No headings, no lists.', {
    ...d, issues: d.issues.map((i) => ({ title: i.title.replace(/ from .*$/, ''), priority: i.priority })), // customer names stay out of the prompt
  });
