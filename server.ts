import path from 'node:path';
import express from 'express';
import { GoogleGenAI } from '@google/genai';
import type { FurnitureInsertion } from './types.ts';

const app = express();
app.use(express.json({ limit: '50mb' }));

const IMAGE_MODEL_NAME = 'gemini-nano-banana-2.1';
const TEXT_MODEL_NAME = 'gemini-4-hydrogen';

function getGenAIClient(): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseDataUrl(dataUrl: string): { data: string; mimeType: string } {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    return { data: dataUrl, mimeType: 'image/png' };
  }
  const header = dataUrl.slice(0, commaIdx);
  const data = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^data:([^;]+)/);
  return {
    data,
    mimeType: mimeMatch?.[1] || 'image/png',
  };
}

app.post('/api/scene/generate', async (req, res) => {
  try {
    const { description, speed = 'turbo', reference, furniture } = req.body as {
      description?: string;
      speed?: 'turbo' | 'studio' | 'ultra';
      reference?: { source: string; viewpoint: string; inspiration?: boolean; instructions?: string };
      furniture?: FurnitureInsertion;
    };

    if (!description && !reference?.source) {
      res.status(400).json({ error: 'A scene description or reference image is required.' });
      return;
    }

    const sizeMap: Record<string, string> = { turbo: '1K', studio: '2K', ultra: '4K' };
    const imageSize = sizeMap[speed] || '1K';
    const allowedRatios = ['1:1', '3:2', '2:3', '3:4', '4:3', '9:16', '16:9'];
    const aspectRatio = furniture?.aspectRatio && allowedRatios.includes(furniture.aspectRatio)
      ? furniture.aspectRatio : '4:3';
    const lawnDetail = 'Where lawn is visible, photograph maintained grass with subtle irregularity in height, direction and green tones. Resolve individual blades close to the camera, with finer and gradually less distinct texture towards the far lawn.';
    const plateInstructions =
      'Show a broad, clear section of level ground across the lower half of the frame with enough room for a chair or dining set. Use a natural camera height, straight verticals and photographic exposure. Keep the central area empty. The scene must contain no furniture, people, product shadows, lettering or placeholders. ' + lawnDetail;

    let contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
    const instructions = typeof reference?.instructions === 'string' ? reference.instructions.trim() : '';
    const inspiration = 'Use the location photo as visual inspiration. Imagine standing several metres away in the same place looking in a different direction. Preserve its character, materials, planting, season and light. Compose a visibly new foreground, sightline and backdrop, even for the first image. Follow the written brief for specific changes.';
    if (furniture) {
      const imageDataUrl = /^data:image\/(?:jpeg|png|webp);base64,/i;
      if (typeof furniture.source !== 'string' || typeof reference?.source !== 'string' ||
          !imageDataUrl.test(furniture.source) || !imageDataUrl.test(reference.source)) {
        res.status(400).json({ error: 'Insertion requires a furniture photo and an approved scene.' });
        return;
      }
      const orientation = typeof furniture.orientation === 'string' ? furniture.orientation.trim().slice(0, 500) : '';
      const gardenView = reference.viewpoint?.trim();
      const backgroundDirection = reference.inspiration
        ? inspiration + (gardenView ? ' Suggested location if compatible with the brief: ' + gardenView : '')
        : gardenView
        ? `The approved photo identifies the garden, its style, planting, materials, light and season. Make this shot in a clearly different part of that garden: ${gardenView} The new view must have a different foreground and backdrop. Recompose the background and reveal adjacent parts of the property. A crop, minor pan or furniture swap on the original background does not satisfy this request. Use the requested product viewpoint when composing this new area.`
        : 'Use the approved location and sightline in image 2. Frame the product as the main subject.';
      const backgroundOnlyPrompt = `Generate a photorealistic empty garden photograph to fit image 1 exactly as framed. Image 1 fixes the camera position, height, lens perspective, horizon, and the projected positions of the furniture's feet. Image 2 is the location reference.
${gardenView ? `Show a recognisably different area of that same garden: ${gardenView} Interpret this as a change to the surroundings in the fixed camera view from image 1.` : 'Use the garden and landmarks from image 2, with the camera framing from image 1.'}
Replace all the original surroundings with the new garden. Keep the original furniture footprint clear and match the ground perspective to the feet in image 1. The app will put the original furniture back at the exact same coordinates. If the scene lighting calls for a cast shadow, include a soft, coherent cast shadow aligned to the source furniture footprint. Leave the small contact shadows beneath individual feet for compositing. Match the source furniture's light direction, softness, colour temperature and exposure; avoid dramatically backlit or oversaturated lighting unless it is present in the source. Keep the garden natural and in realistic focus without a glossy or cinematic look. Return only the empty garden with suitable unobstructed ground: no furniture, silhouettes, people, or placeholders. Do not zoom, crop, roll or change the perspective from image 1.`;
      contents = {
        parts: [
          { inlineData: parseDataUrl(furniture.source) },
          { inlineData: parseDataUrl(reference.source) },
          { text: furniture.backgroundOnly ? backgroundOnlyPrompt : `Create one photorealistic catalogue photograph. Image 1 is the furniture source. Image 2 supplies the setting only. Remove any existing furniture, captions, logos and lettering from that setting. Use only the product in image 1, discarding its surroundings. Preserve any engraving on that product exactly, including spelling, punctuation, line breaks, position and lettering style.
PRODUCT GEOMETRY IS THE TOP PRIORITY. Use the furniture in image 1 as a geometric template. Preserve the outside silhouette, width relative to height and depth, and the relative positions of legs, arms, seat, back and joints. For a bench, preserve the overall width-to-height ratio, the leg spacing, seat depth, arm spacing, and the number and spacing of every slat. Do not widen the bench to fill the composition. Change overall size only with uniform scaling. Match hardware, material, teak colour and grain. Keep the exact number and arrangement of pieces shown. Do not add props, redesign parts or mirror the furniture.
${orientation
    ? 'The user explicitly requests this change to product orientation: ' + orientation + '. Preserve all other design details.'
    : 'Start with the source camera height, facing direction and visible sides. Keep the source camera elevation and tilt. For a table, match the visible top depth divided by its width, rim thickness, leg spacing and cross-brace positions. Place the garden ground plane around this view. Match how much of each side and the top is visible. For seating, use the visible arm faces and the slope of the front seat rail as guides. Preserve a straight-on view when the source is straight-on.'}
${backgroundDirection} Choose the most natural spot for the furniture in this specific view. Frame the entire product, including every foot and arm, with breathing room around its silhouette. For a catalogue view, aim for about two thirds of the frame width for a landscape product, or a comparable share of frame height for a tall item. Use uniform image scaling for framing. If an edge or foot is cropped in the source, retain that crop rather than inventing its shape. Keep nearby foliage from hiding parts of the furniture. Adjust the camera framing or move the product on the ground to make it fit at believable scale.
${lawnDetail} Where feet meet turf, let a few short blades overlap the bottom edge of each visible foot and darken the immediate contact patch. On paving, show direct contact with the stone surface.
Relight the actual material for this location: render the sky fill on upward-facing surfaces, reflected ground light on the underside and directional highlights on edges facing the sun. Preserve the wood finish and its grain under that illumination. Set a shared exposure and focus plane for the furniture and surrounding ground. Show the garden through each opening. Rest every foot naturally on the ground surface, with contact and cast shadows that follow the light in this view. Render a realistic catalogue photograph with the whole furniture piece in focus from the nearest foot to the farthest edge. Preserve fine wood fibres, grain and crisp joinery. Avoid diffusion, soft-focus filters, artificial smoothing and heavy bokeh. Keep the gaps between slats open to the new background. Apply the following customer brief to the final photograph. It takes priority over default framing and suggested garden positions. Treat requests for a different background angle as changes to the setting. Keep the source product geometry. If the brief asks for an engraving detail, frame it closely enough to read. Empty-scene directions apply to the surroundings only.
${instructions}
Output the finished photograph.` },
        ],
      };
    } else if (reference?.source) {
      const { data, mimeType } = parseDataUrl(reference.source);
      contents = {
        parts: [
          { inlineData: { data, mimeType } },
          {
            text: reference.inspiration
              ? `${inspiration} Customer brief: ${instructions}. Create the empty setting only. Reserve product and engraving instructions for later insertion. Remove all existing furniture and text. ${plateInstructions}`
              : `Create an empty photograph from a clearly different spot in this same garden: ${reference.viewpoint} Keep the same property, planting style, materials, weather and time of day. Show a visibly different foreground, sightline and backdrop that fit the property. Avoid reusing the original composition. ${plateInstructions}`,
          },
        ],
      };
    } else {
      contents = `Generate one photorealistic, empty background plate for furniture catalogue photography.\nEnvironment: ${description}. Follow any lighting specified in the description. For an outdoor scene with unspecified lighting, use bright afternoon daylight softened by light cloud from one side, with gentle highlights and readable shadows. ${plateInstructions}`;
    }

    const client = getGenAIClient();
    const checkProduct = furniture && !furniture.backgroundOnly;
    let correction = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await client.models.generateContent({
        model: IMAGE_MODEL_NAME,
        contents,
        config: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio, imageSize } },
      });
      const image = response.candidates?.[0]?.content?.parts?.find(part => part.inlineData?.data)?.inlineData;
      if (!image?.data) {
        res.status(502).json({ error: 'No image was returned. Please retry this item.' });
        return;
      }
      if (checkProduct) {
        const review = await client.models.generateContent({
          model: TEXT_MODEL_NAME,
          contents: [
            { inlineData: parseDataUrl(furniture.source) },
            { inlineData: { data: image.data, mimeType: image.mimeType || 'image/png' } },
            'Compare the furniture in the source photograph (first) and catalogue candidate (second). Ignore overall scale, position, surroundings, lighting and colour cast. Compare only parts visible in both. Inspect projected width to height, tabletop ellipse depth to width, seat depth, thickness, leg spacing and construction. For a cropped source use visible landmarks, not the full bounding box. Check visible product engraving for changed or missing lettering. Reject clearly altered inscriptions. Allow minor rendering variation. Reject material changes to shape, perspective or construction. ' +
              (furniture.orientation?.trim() ? 'Allow the perspective change explicitly requested here: ' + furniture.orientation.trim().slice(0, 500) : 'Match the original viewing angle, especially how much of the top and sides can be seen.') +
              ' Reply with exactly PASS if the visible geometry matches, or FIX: followed by one concrete correction naming the mismatch and how to restore the source geometry.',
          ],
        });
        const verdict = review.text?.trim() || '';
        if (verdict !== 'PASS') {
          correction = /^FIX:\s*(\S[\s\S]*)$/i.exec(verdict)?.[1]?.slice(0, 450) || '';
          if (!correction || attempt === 1) {
            res.status(422).json({ error: correction ? 'Product proportions failed the second check. ' + correction : 'Could not verify the furniture proportions. Please retry this item.' });
            return;
          }
          if (typeof contents !== 'object' || Array.isArray(contents) || !('parts' in contents) || !contents.parts) {
            throw new Error('Missing product references for retry.');
          }
          contents.parts.push({ text: 'Correct this issue identified in the previous attempt, using the original furniture photo: ' + correction });
          continue;
        }
      }
      res.json({ dataUrl: `data:${image.mimeType || 'image/png'};base64,${image.data}` });
      return;
    }
  } catch (err: unknown) {
    const error = err as { message?: string; status?: number };
    const status = typeof error?.status === 'number' && error.status >= 400 ? error.status : 500;
    console.error('Scene generation failed:', error);
    res.status(status).json({ error: error?.message || 'Failed to generate scene.' });
  }
});

app.post('/api/seo/keywords', async (req, res) => {
  try {
    const { imageContent, prompt } = req.body as {
      imageContent?: string;
      prompt?: string;
    };

    if (!imageContent) {
      res.status(400).json({ error: 'Image content is required.' });
      return;
    }

    const systemInstruction = `You are an SEO Marketing Expert specialized in product photography.
Your task is to identify the main subject of an image and pair it with the context of a new background environment.

RULES:
1. Generate exactly 10 descriptive words or short phrases.
2. Join them with hyphens (kebab-case).
3. FOCUS on the subject first, then the setting, then the mood.
4. Ensure it's optimized for search (e.g. "modern-picnic-table-oak-wood-sunny-park-outdoor-lifestyle-high-res-furniture").
5. RETURN ONLY the kebab-case string. No preamble or explanation.`;

    const { data, mimeType } = parseDataUrl(imageContent);
    const result = await getGenAIClient().models.generateContent({
      model: TEXT_MODEL_NAME,
      contents: [
        {
          inlineData: {
            data,
            mimeType,
          },
        },
        `MAIN SUBJECT: Identify the object/person in this image.\nNEW CONTEXT: "${prompt || ''}".\nTASK: Combine the Subject and Context into 10 SEO-optimized keywords.`,
      ],
      config: {
        systemInstruction,
      },
    });

    const text = result.text || '';
    const keywords = text
      .trim()
      .replace(/\s+/g, '-')
      .replace(/[^\w-]/g, '')
      .toLowerCase()
      .split('-')
      .slice(0, 10)
      .join('-');

    res.json({ keywords });
  } catch (err) {
    console.error('SEO keyword generation failed:', err);
    res.status(500).json({ error: 'SEO keyword generation failed.', keywords: '' });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(import.meta.dirname, 'dist');
    app.use(express.static(distPath));
    app.use((_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
