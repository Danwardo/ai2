// Variations of one scene description, one per product, so a batch of products does not all end up in the
// same garden. Written by the text model through the WordPress plugin.
import { gemini } from './wordpress.ts';
import { restBody, TEXT_MODEL } from './originalGenerate.ts';

export const VARIATION_INSTRUCTION = `You write short location briefs for photographing teak garden furniture in British gardens. A shop's product photos are each made from one brief, and they should not all show the same garden.

Rewrite the brief you are given as the requested number of different briefs.
- Keep everything the brief asks for or rules out in every one of them (for example "no house in background").
- Keep its style: short and plain, the way a photographer notes a location. One or two sentences each.
- Vary the kind of garden, its planting and flower colours, its boundary (old brick wall, stone wall, hedge, fence, open view), the month from May to September, and the weather and light.
- Do not change what the furniture stands on: that stays as in each product's own photo.
- Never use words such as photorealistic, stunning, lush, cinematic, vibrant or 4K.`;

export async function writeVariations(brief: string, count: number): Promise<string[]> {
  const reply = await gemini(TEXT_MODEL, restBody(
    [{ text: `Brief: ${brief.trim()}\nNumber of briefs: ${count}` }],
    VARIATION_INSTRUCTION,
    { responseMimeType: 'application/json', responseSchema: { type: 'ARRAY', items: { type: 'STRING' } } },
  ));
  return parseVariations(reply.text, count);
}

/** The briefs from the model's reply: a JSON array, or one per line if it answered in plain text. */
export function parseVariations(text: string, count: number): string[] {
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    list = text.split('\n').map(line => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, ''));
  }
  const briefs = (Array.isArray(list) ? list : [])
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.trim())
    .filter(item => item.length > 8);
  if (!briefs.length) throw new Error('No variations came back. Try again.');
  return briefs.slice(0, count);
}
