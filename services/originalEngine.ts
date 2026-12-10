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
  viewpoint: string; inspiration?: boolean; instructions?: string
}, product?: FurnitureInsertion) {
  const setting = (reference ? reference.instructions : description)?.trim() || '';

  if (product?.refreshGround) {
    // The app puts the real furniture back afterwards and only borrows the light the model gives it, so
    // the model may relight the furniture freely. It must keep the frame, or the result cannot be lined up.
    // Cut-off furniture made Nano Banana Pro pull the camera back to show the whole set. A padded frame
    // gives it that room, so it can keep the photograph where it is; the app crops the border off again.
    const framing = product.padded ? [
      'The photograph sits in the middle of a larger frame. The band around it is only a soft, blurred stretch of its edges, standing in for what the camera did not capture. Keep the photograph\'s part of the frame exactly where it is, at the same size, with the same camera angle: do not zoom, shift or re-frame it.',
      'Replace the blurred band with real, sharp detail, continuing the photograph outward: complete the furniture where the photograph cuts it off, and continue the ground and the new surroundings, so the whole frame is one photograph with no border, frame or vignette.',
    ] : [
      'Keep the framing exactly: the same zoom, crop and camera angle. Where furniture is cut off by the edge of the photo, keep it cut off in exactly the same place. Do not zoom out or show more of it.',
    ];
    return {
      // February's compositor brief (the app's best results), reworded for gardens and without capitals.
      systemInstruction: COMPOSITOR,
      text: [
        'Edit this real photograph.',
        ...framing,
        'Keep the furniture in exactly the same place, at the same size and angle, with its shape, slats, joints and grain.',
        'Relight the furniture for the new setting, as it would look photographed there: the colour of the light, soft shade where plants block the sun, its highlights, and a faint green bounce from the lawn.',
        'Recreate the ground the furniture stands on as a well-kept version of the same kind of surface (for a lawn: healthy, evenly mown grass), in the same place and perspective, with the furniture\'s shadows in the same places and directions.',
        `Replace everything behind the furniture with this setting: ${setting}`,
        'Keep this camera\'s position, height and tilt: the new ground runs back from the furniture at the same angle as the ground in the photograph, and everything behind it is seen from that height, with matching perspective and horizon.',
        'Keep the direction of the light as in the photograph, and its focus, background blur, grain and contrast, so the result looks like one untouched frame from the same camera.',
        'Add no furniture, people or props.',
        ...(product.sceneImage ? ['Image 2 is a strip of the same garden, cut from above the furniture in another photograph. Recreate that garden here: its walls, planting, flower colours and light, as this camera would see them. Image 1\'s furniture, its arrangement and its camera stay exactly as they are in image 1.'] : []),
      ].join('\n'),
    };
  }

  if (product?.fill) {
    // The app has already blanked everything the model may change. Its only job is to fill the grey.
    return {
      systemInstruction: undefined,
      text: [
        'This is a real photograph. The flat grey area has been cut out of it.',
        `Fill only the grey area with this setting: ${setting}`,
        'Everything that is not grey is real and stays exactly as it is, with the same framing, camera position and angle. Do not move, resize, redraw or re-frame anything. Where furniture is cut off by the edge of the photo, keep it cut off in exactly the same place.',
        'Build the new surroundings for this camera\'s own position, height and angle: continue the ground plane of the photograph into the distance with matching perspective and horizon. Where the grey reaches the furniture, make the ground beneath it with soft contact shadows under every foot.',
        'Match the photograph\'s light direction, softness and colour, its focus and background blur, its grain and contrast, so the filled area belongs to the same untouched frame.',
        'Fill every grey pixel. Add no furniture, people or props.',
      ].join('\n'),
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
    lines.push(`Replace only the background of this photograph with this setting: ${setting}`);
    lines.push('Build the surroundings for this photograph\'s own camera position, height and angle, with matching perspective and horizon. A view looking down shows mostly the ground around the furniture; a lower view shows more of the garden behind it.');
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

/*
 * Masked edits (Nano Banana 2.1). Without a mask, Nano Banana (Pro above all) re-composes the photo the
 * way an art director would: with close-up, cropped furniture it pulled the camera back to show the whole
 * set, and those results could not be lined up. A mask says which pixels it may paint, so the furniture,
 * framing and camera are held by the image itself, not only by the wording.
 *
 * Part order follows Google's pattern for mask edits: brief, photo, mask sentence, mask.
 */
/*
 * From the February app (migrated_prompt_history), whose whole-photo edits on Nano Banana Pro at 4K gave
 * the most realistic gardens: a compositor role with spatial rules, the photo sent whole, the result used
 * as it came back.
 */
export const COMPOSITOR = [
  'You are a high-precision photographic compositor. You replace the surroundings of real photographs of garden furniture while keeping a perfect spatial lock on the furniture.',
  'The furniture keeps exactly the same size, position and proportion relative to the edges of the frame as in the original. Do not zoom, scale or move it.',
  'Do not add chairs, tables, parasols, cushions or any other furniture or objects that are not in the original photograph.',
  'Match the horizon line, tilt and focal length of the original photograph exactly.',
  'When a second photograph is given, take only its garden, materials and light. Never copy its objects, furniture or camera angle.',
].join('\n');

export const MASK_SENTENCE = 'Apply the edit only inside the white region of the following mask.';

export type BriefPart = { text: string } | { image: string };

export function maskedParts(setting: string, product: FurnitureInsertion): BriefPart[] {
  if (!product.mask) throw new Error('A masked edit needs a mask.');
  if (product.relight) {
    return [
      { text: [
        'Relight the furniture in this photograph so it looks photographed in this garden, in this light.',
        'Change only how the light falls on the furniture: the colour of the daylight, soft shade where nearby plants and walls block the sun, its highlights, and a faint green bounce from the lawn on its lower surfaces.',
        'Keep the furniture\'s shape, position, size, slats, joints, grain and the wood\'s own colour, and keep the framing exactly the same.',
      ].join('\n') },
      { image: product.source },
      { text: MASK_SENTENCE },
      { image: product.mask },
    ];
  }
  if (product.region === 'lawn') {
    return [
      { text: [
        'Make the ground in the white region a well-kept version of itself: for grass, a healthy, evenly mown lawn with fine natural texture and an even green; for paving or a path, clean and even.',
        'Keep it exactly where it is: the same outline, the same perspective receding into the distance, the same mowing direction and the same light, with every shadow of the furniture in the same place, with the same shape and softness.',
        'Keep everything outside the white region exactly as it is.',
      ].join('\n') },
      { image: product.source },
      { text: MASK_SENTENCE },
      { image: product.mask },
    ];
  }
  if (product.region === 'garden') {
    const reach = product.groundReach;
    const up = reach !== undefined && reach < 1 ? Math.round((1 - reach) * 100) : null;
    const camera = up === null ? ''
      : ` In this photograph the lawn fills the frame from the bottom up to ${up}% of its height${up >= 60 ? ', because the camera looks down on it' : ''}; that line stays exactly where it is.`;
    const garden: BriefPart[] = [
      { text: [
        `Replace the white region of this photograph with this setting: ${setting.trim() || 'a well-kept English garden'}`,
        'The lawn and the furniture are real and stay exactly as they are. The new garden begins exactly where this lawn ends, at the distance of the lawn\'s far edge.',
        `Keep this camera: its position, height, tilt and lens.${camera} Show the new garden as this camera sees it, standing on the far edge of the lawn, with everything sized for that distance, using the furniture for scale.`,
        'Match the photograph\'s light direction, focus and background blur, grain and contrast, so the result reads as one untouched frame from the same camera.',
        'Add no furniture, people or props.',
      ].join('\n') },
      { image: product.source },
      { text: MASK_SENTENCE + ' The black region is the real lawn and furniture: leave it exactly as it is.' },
      { image: product.mask },
    ];
    if (product.sceneImage) {
      garden.push(
        { text: 'The next image is the garden this set of photos is taken in. Recreate this garden beyond the lawn, seen from this photograph\'s own camera position, height and tilt: only what fits in the white region, at that distance. Do not copy its framing, its lawn or its furniture.' },
        { image: product.sceneImage },
      );
    }
    return garden;
  }
  const parts: BriefPart[] = [
    { text: [
      `Replace the background of this photograph of garden furniture with this setting: ${setting.trim() || 'a well-kept English garden'}`,
      'The furniture is real and stays exactly as photographed. Keep the camera exactly as it is: the same framing, zoom, viewpoint, height and angle. Furniture cut off by the edge of the photo stays cut off in the same place.',
      'Recreate the ground under and around the furniture as a well-kept version of the same kind of surface (for a lawn: healthy, evenly mown grass with natural texture), continuing the photograph\'s own ground plane and perspective, with soft contact shadows under every foot and the furniture\'s shadows falling the same way as in the photograph.',
      'Build everything behind the furniture for this camera\'s own position, height and angle: a view looking down shows mostly ground, a lower view shows more of the garden behind. Show the new setting through the gaps between the slats.',
      'Match the photograph\'s light direction, focus and background blur, grain and contrast, so the result reads as one untouched frame from the same camera.',
      'Add no furniture, people or props.',
    ].join('\n') },
    { image: product.source },
    { text: MASK_SENTENCE + ' The black region is the real furniture: leave it exactly as it is.' },
    { image: product.mask },
  ];
  if (product.sceneImage) {
    parts.push(
      { text: 'The next image is the garden this set of photos is taken in. Recreate this garden around the furniture: the same walls, planting, flower colours, lawn and light, seen from this photograph\'s own camera position and angle. Do not copy its framing or its furniture.' },
      { image: product.sceneImage },
    );
  }
  return parts;
}

/*
 * Sharing a location across a batch. Sending the first finished photo (or an empty version of it) as an
 * image made the model paste that same backdrop behind every photo, whatever its camera angle. A
 * written description of the place lets each photo get its own background, built for its own
 * perspective, while the garden stays recognisably the same.
 */
export const sceneDescriptionInstruction = `Describe the place in this photograph so that another photographer could find the same garden and photograph it from other angles. Ignore the furniture and the lighting.
Cover: the ground surface under and around the furniture; what stands behind and to each side of the furniture (arches, trellis, walls, fences, paths, hedges, trees) and roughly where; the planting with plant types, flower colours and heights; what lies further back; the season.
Write 90 to 150 words of plain, factual prose in British English. No adjectives of praise or mood.`;
