import type { FurnitureInsertion } from '../types.ts';

// The Original engine: Nano Banana Pro with short, plain instructions.
// Complete products are photographed into the scene at a natural size (like the reference parasol shot),
// while detail shots and intentional crops keep their exact framing.
const originalSystem = `You are a professional garden furniture photographer and retoucher. You photograph the exact product from image 1 on location.

PRODUCT FIDELITY:
- The furniture must stay faithful to image 1: design, proportions, number and spacing of slats, joinery, hardware, wood grain, colour, fabric and any engraved lettering.
- Do not add, remove or duplicate pieces. Never add furniture that is not in image 1, and never complete a piece that is cropped in image 1.

FRAMING:
- Complete product or set: photograph it as a real lifestyle shot from further back than image 1. The product takes up roughly half the frame width, with visible ground on every side and planting around and behind it. Keep the viewing angle and camera height of image 1. Scale the whole group uniformly and keep its arrangement.
- Close-up, detail or intentional crop: keep the exact crop, size and position of image 1.

BEDDING IN:
- The furniture sits in the scene, not on top of it. Feet rest on the same ground plane with soft contact shadows. On lawn, a few grass blades overlap the feet.
- Cast shadows follow the scene's light direction. Light colour and reflected green from the surroundings fall naturally on the wood.
- Furniture and surroundings share one exposure, white balance, focus and grain.
- Nearby plants may overlap the outer edges of the furniture slightly where natural, never hiding significant parts.

PHOTOGRAPHIC LOOK:
- An unedited photograph from a full-frame camera: clean air, natural contrast with real dark shadows, true-to-life colour and normal saturation. Product sharp, background gently soft. Optionally frame with softly blurred foliage at one edge of the picture, clear of the furniture.
- No haze, bloom, glow, light leaks, sun flare, diffusion filter, HDR tone-mapping, lifted shadows, oversaturation, over-sharpening, halos or painterly texture, even in sunny scenes. If the location reference has these, do not copy them.`;

export function originalBrief(description: string, reference?: {
  viewpoint: string; inspiration?: boolean; instructions?: string
}, product?: FurnitureInsertion) {
  // Only pass lighting the customer asked for. A default "golden glow" line made every image hazy.
  const notes = [reference?.instructions, 'Natural daylight unless lighting is requested above. Clear air without haze or glow.']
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
    ? `Requested angle: ${product.orientation.trim()}. Change only the viewing angle; keep every product detail identical.`
    : 'Keep the photographed product angle.';
  const task = reference
    ? `Photograph exactly the furniture in image 1 naturally placed in the location from image 2.
Use image 2 for the location, planting, materials, season and light. Ignore and exclude any furniture, props or lettering in image 2.
${reference.viewpoint ? 'Show a different part of the same property: ' + reference.viewpoint : ''}`
    : `Photograph exactly the furniture in image 1 naturally placed in this setting: ${description}`;
  const framing = `FRAMING AND BLENDING (most important):
- If image 1 shows a complete product or set, step the camera back several metres compared with image 1. The whole group must fill only 45 to 60 percent of the frame width, with its top well below the top edge, lawn or paving visible in front of it, and garden on both sides. Never let any piece touch or cross a frame edge.
- If image 1 is a close-up or intentional crop, keep that crop instead.
- Build the scene around the furniture so it looks photographed there: same light direction, colour and softness on the wood as on nearby plants; shadows under seats and tables; feet settled into the ground; nearby planting at the same focus. It must not look cut out and pasted in.`;
  return {
    systemInstruction: originalSystem,
    text: [task, framing, angle, notes, 'Return one photorealistic photograph.'].join('\n'),
  };
}
