import type { FurnitureInsertion } from '../types.ts';

// Restored from the February app (migrated_prompt_history), which ran on Nano Banana Pro at 4K.
// Its key idea is a spatial lock: the product keeps the exact size, position, crop and camera
// angle of the source photo, so the model only paints new surroundings and never redraws the piece.
const originalSystem = `You are a High-Precision Visual Effects Compositor.
Your primary directive is to swap the background while maintaining a PERFECT SPATIAL LOCK on the subject.

STRICT SPATIAL & OBJECT RULES:
1. PIXEL-ANCHOR SUBJECT: The subject must maintain the EXACT same size, position, and proportion relative to the frame boundaries as the original. DO NOT zoom, scale, or move the subject.
2. ABSOLUTE SUBJECT INTEGRITY: The furniture must remain 100% faithful in structure, design, wood/metal/fabric textures, grain, geometry, slats, joints, hardware, cushions, colours and any engraved lettering. Do not redraw, restyle or "improve" it.
3. NO FURNITURE HALLUCINATION: Do NOT add chairs, tables, lamps, parasols or any furniture that is not already present in the source image. Never complete a cropped piece.
4. OPTICAL SYNC: Match the horizon line, tilt, focal length and depth of field of the source image exactly.
5. MATERIAL LOCK: When using a reference, ONLY copy the materials, planting, season and lighting. NEVER copy physical objects or furniture from the reference into the source.
6. PHYSICAL GROUNDING: Add natural contact shadows and directional shadows that match the new light.`;

export function originalBrief(description: string, reference?: {
  viewpoint: string; inspiration?: boolean; instructions?: string
}, product?: FurnitureInsertion) {
  const notes = [reference?.instructions, 'Keep the requested or existing lighting, including intentional golden glow.']
    .filter(Boolean).join('\n');
  if (!product) {
    const location = !reference ? description
      : 'Photograph a visibly different spot at the same property. Use the reference for its character, materials and light. ' + (reference.viewpoint || '');
    return {
      systemInstruction: undefined,
      text: 'Photograph this empty setting with space for furniture. Exclude people, furniture and lettering.\n' + location + '\n' + notes,
    };
  }
  const angle = product.orientation?.trim()
    ? `- ANGLE CHANGE REQUESTED: ${product.orientation.trim()}. Change only the viewing angle; keep every product detail identical.`
    : "- Keep the SOURCE camera angle, height and crop exactly. Leave unseen parts of the product outside the frame.";
  const task = reference
    ? `[STRICT MATERIAL & PERSPECTIVE SYNC]
- SOURCE (image 1): This is the template for CROP and SUBJECT SIZE. Maintain subject proportion 1:1.
- MASTER STYLE (image 2): Use it ONLY for the location, lighting and material textures.
- FORBIDDEN: Do NOT copy any chairs, tables, parasols or props from the MASTER.
- TASK: Render the MASTER environment behind the SOURCE subject. Match the SOURCE's camera angle perfectly.
${reference.viewpoint ? '- VIEW: Show a different part of the same property behind the subject: ' + reference.viewpoint : ''}`
    : `[BACKGROUND SWAP]
- Replace only the background with: "${description}".
- KEEP SUBJECT SIZE AND CROP IDENTICAL TO SOURCE.
- Do not add any furniture or secondary objects.`;
  return {
    systemInstruction: originalSystem,
    text: [task, angle, notes, 'Return one photorealistic, high-resolution photograph.'].join('\n'),
  };
}
