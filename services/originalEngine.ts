import type { FurnitureInsertion } from '../types.ts';

/*
 * The Original engine: the February method.
 *
 * Why February looked real: the model never invented a whole photograph. It edited the real product
 * photo and replaced only what was behind the furniture. The camera, lens blur, grain, colour and light
 * all stayed those of a real camera, so the new background had to match them. The shared location for a
 * batch was itself one of those edits (the first finished photo), never a text-to-image "empty scene".
 *
 * Things that made later versions look fake, and are deliberately absent here:
 * - generating an empty garden from text and then fitting furniture into it (stock, over-crisp greenery)
 * - asking the model to pull back and re-place the set (it redraws every chair and the whole scene)
 * - aesthetic words such as photorealistic, 4K, professional, golden glow, lush (they push a glossy look)
 * - lists of looks to avoid (they put those looks into the prompt)
 */
const system = `You are a precise photo compositor. You change the background of a real photograph and keep the photograph itself.

1. Keep the furniture exactly as photographed: shape, proportions, slats, joints, fixings, grain, colour, wear and any engraving. Keep its size and position in the frame. Do not move, zoom, crop, redraw or tidy it.
2. Keep the camera: the same viewpoint, height, tilt, horizon, lens and framing. Show the new surroundings from exactly this camera.
3. Keep the light: the furniture keeps its own highlights and shadows, and the new surroundings are lit by the same light, with the same direction, softness, colour and time of day. Only if the brief asks for different light, relight the furniture and surroundings together and keep every product detail.
4. Keep the optics: the same focus and background blur, grain, colour grade, contrast and saturation as the photograph, so the result reads as one untouched frame from the same camera.
5. Keep the ground the furniture stands on, with its real contact shadows, wherever it suits the new setting. A lawn may be made healthy and evenly mown, keeping its real light, shadows and texture. If the setting needs a different surface, rebuild it under the furniture with the same contact shadows under every foot.
6. Add no furniture, people or props, and never complete a piece that the frame cuts off.`;

export function originalBrief(description: string, reference?: {
  viewpoint: string; inspiration?: boolean; instructions?: string; clear?: boolean
}, product?: FurnitureInsertion) {
  const setting = (reference ? reference.instructions : description)?.trim() || '';

  if (reference?.clear) {
    // Turns the first finished photo into the shared location. It must hold no furniture: when the
    // reference already shows the finished set, the model copies it instead of editing the next photo.
    return {
      systemInstruction: undefined,
      text: 'Remove all the furniture from this photograph: every chair, table and anything standing on them. Fill the space with the ground and planting that would be behind them, continuing their texture, light and shadows. Do not change any other part of the photograph.',
    };
  }

  if (!product) {
    // Only used when there is no product photo to build around (not the recommended path).
    return {
      systemInstruction: undefined,
      text: `An unretouched daylight photograph taken with a full-frame camera at standing height: ${setting || 'a garden'}. Leave clear ground in the middle for furniture. No people, furniture or text.`,
    };
  }

  const lines: string[] = [];
  if (!reference) {
    lines.push(`Replace only the background of this photograph with: ${setting}.`);
  } else if (reference.inspiration) {
    lines.push('Image 1 is the product photograph. Image 2 is a location photo to use as inspiration.');
    lines.push('Replace only the background of image 1 with a location in the spirit of image 2: the same kind of planting, materials and season, seen from image 1\'s camera.');
    lines.push('Do not copy any furniture, parasols or props from image 2.');
    if (setting) lines.push(`Setting notes: ${setting}`);
  } else {
    lines.push('Image 1 is the product photograph to edit. Image 2 is an empty view of the location for this batch.');
    lines.push('Replace only the background of image 1 with that location, seen from image 1\'s own camera position and angle. The result keeps image 1\'s composition and framing.');
    lines.push('From image 2 take only the place itself: its lawn, paving, planting, walls, trees and season.');
    if (reference.viewpoint) lines.push('Image 1\'s camera may face a neighbouring part of the same garden, so show whatever part of that place this angle would naturally see.');
    if (setting) lines.push(`Setting notes: ${setting}`);
  }

  const angle = product.orientation?.trim();
  if (angle) {
    lines.push(`Requested change to the furniture: ${angle}. Apply only this change and keep every product detail identical.`);
  } else {
    lines.push('Keep the furniture, its size, position and crop, and the camera exactly as they are.');
  }
  lines.push('Do not change any other part of the photograph.');

  return { systemInstruction: system, text: lines.join('\n') };
}
