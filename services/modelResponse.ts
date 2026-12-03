type ImagePart = { inlineData?: { data?: string; mimeType?: string }; thought?: boolean };
type ImageResponse = { candidates?: { content?: { parts?: ImagePart[] } }[] };

// Nano Banana Pro can return interim "thinking" images before the final render, and the final image is
// the last one. Take the last image part that is not marked as a thought, never the first image found.
export function finalImage(response: ImageResponse) {
  const parts = (response.candidates?.[0]?.content?.parts ?? []).filter(p => p.inlineData?.data);
  const final = parts.filter(p => !p.thought).pop() ?? parts.pop();
  return final?.inlineData;
}
