import type { FurnitureInsertion } from '../types.ts';

// Recovered from Danwardo/ai-image 94e969dd. Only the fixed-location clause
// changes when the user asks for a different view of the property.
const originalSystem = `You are a world-class architectural visualizer and product compositor.
Your mission is to seamlessly insert physical furniture products into 3D interior/exterior scenes with flawless realism, perspective alignment, and photographic accuracy.

CORE TENETS:
1. ABSOLUTE SUBJECT INTEGRITY: The furniture piece depicted in the first image must remain 100% faithful in structure, design, wood/metal/fabric textures, geometry, seams, cushions, and colors. Do not hallucinate alterations, redesigns, or variations.
2. ZERO EXTRA FURNITURE: Under no circumstances should duplicate or random new pieces of furniture (chairs, couches, tables) be introduced. Only insert the exact furniture provided.
3. PHYSICAL GROUNDING: Ground the furniture firmly on the floor plane with realistic contact ambient occlusion directly beneath the legs/base and natural directional drop shadows matching the environment's light sources.
4. ARCHITECTURAL HARMONY: Blend the furniture into the scene's ambient illumination and reflections while leaving the reference room's architectural elements, walls, flooring, and background intact.`;

export function originalBrief(description: string, reference?: {
  viewpoint: string; inspiration?: boolean; instructions?: string
}, product?: FurnitureInsertion) {
  const fresh = reference?.inspiration || reference?.viewpoint;
  const location = !reference ? description : fresh
    ? 'Photograph a visibly different spot at the same property. Use the reference for its character, materials and light. ' + (reference.viewpoint || '')
    : 'Use the location and view in image 2.';
  const brief = [location, reference?.instructions, 'Keep the requested or existing lighting, including intentional golden glow.'].filter(Boolean).join('\n');
  if (!product) return {
    systemInstruction: undefined,
    text: 'Photograph this empty setting with space for furniture. Exclude people, furniture and lettering.\n' + brief
  };
  const systemInstruction = !reference || fresh
    ? originalSystem.split(' while leaving the reference room')[0] + '.'
    : originalSystem;
  const task = reference
    ? 'Photograph exactly the furniture in image 1 naturally placed in the setting from image 2. Ignore any products in image 2. Match the light, reflected colour and directional shadows.'
    : 'Background Replacement Task:\n- Keep the foreground furniture product in the input image completely unchanged in shape, material, texture, and color.\n- Generate and place it within this new background setting.\n- Cast realistic contact and directional shadows on the ground matching the new setting.\n- Do not duplicate or add extra furniture items.';
  return { systemInstruction, text: [task, brief,
    'Keep proportions, arrangement and every engraved character exact. For a complete set, choose a natural position and uniform scale with room around it and a clear view of every piece. For an intentional crop or detail, preserve the framing and leave unseen parts outside the frame.',
    product.orientation || 'Keep the photographed product angle.'
  ].join('\n') };
}
