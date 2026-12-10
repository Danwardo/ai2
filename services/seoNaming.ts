// Descriptive file names for finished photos. Shared by the server and the WordPress plugin.

export const SEO_NAMING_INSTRUCTION = `Write one short British English filename for this finished furniture photograph.
Start with the specific product type and recognisable design or material. Add a distinctive visible feature of this particular scene, such as a lavender border, stone terrace or shaded lawn. Use the suggested emphasis only when visible. For a detail shot name the visible detail. Never transcribe personal engravings, invent dimensions or include generic marketing words. Return only 5 to 10 lowercase words joined with hyphens, without an extension.`;

export const seoNamingPrompt = (emphasis?: string) => `Suggested emphasis: ${emphasis || 'setting'}. Describe the supplied image.`;

export function cleanKeywords(text: string) {
  return text
    .trim()
    .toLowerCase()
    .replace(/\.(webp|png|jpe?g)\b/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .split('-')
    .filter(Boolean)
    .slice(0, 10)
    .join('-');
}
