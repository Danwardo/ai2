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
      reference?: { source: string; viewpoint: string };
      furniture?: FurnitureInsertion;
    };

    if (!description && !reference?.source) {
      res.status(400).json({ error: 'A scene description or reference image is required.' });
      return;
    }

    const sizeMap: Record<string, string> = { turbo: '1K', studio: '2K', ultra: '4K' };
    const imageSize = sizeMap[speed] || '1K';
    const plateInstructions =
      'Show a broad, clear section of level ground across the lower half of the frame with enough room for a chair or dining set. Use a natural camera height, straight verticals and realistic, soft light. Keep the central area empty. The scene must contain no furniture, people, product shadows, lettering or placeholders.';

    let contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
    if (furniture) {
      const imageDataUrl = /^data:image\/(?:jpeg|png|webp);base64,/i;
      if (typeof furniture.source !== 'string' || typeof reference?.source !== 'string' ||
          !imageDataUrl.test(furniture.source) || !imageDataUrl.test(reference.source)) {
        res.status(400).json({ error: 'Insertion requires a furniture photo and an approved scene.' });
        return;
      }
      const { anchor, customPoint, scaleDepth, lockGroundShadows } = furniture.settings ?? {};
      const position = anchor === 'custom' && Number.isFinite(customPoint?.x) && Number.isFinite(customPoint?.y)
        ? `Place the centre of the furniture footprint around ${customPoint!.x}% from the left and ${customPoint!.y}% from the top.`
        : `Place the furniture ${anchor === 'left' || anchor === 'right' ? 'towards the ' + anchor : 'centrally'} in the scene.`;
      const scale = scaleDepth === 'hero' ? 'Give the product a prominent foreground position.'
        : scaleDepth === 'accent' ? 'Place the product farther back in the scene.' : 'Use a realistic scale relative to the surroundings.';
      const orientation = typeof furniture.orientation === 'string' ? furniture.orientation.trim().slice(0, 500) : '';
      const gardenView = reference.viewpoint?.trim();
      const backgroundDirection = gardenView
        ? `The approved photo identifies the garden, its style, planting, materials, light and season. Make this shot in a clearly different part of that garden: ${gardenView} The new view must have a different foreground and backdrop. Recompose the background and reveal adjacent parts of the property. A crop, minor pan or furniture swap on the original background does not satisfy this request. Choose a camera position in the new area that still matches the product's source angle.`
        : 'Keep the approved location, background and framing as close to image 2 as possible.';
      contents = {
        parts: [
          { inlineData: parseDataUrl(furniture.source) },
          { inlineData: parseDataUrl(reference.source) },
          { text: `Create one photorealistic catalogue photograph. Image 1 is the furniture source. Image 2 is the approved location. Insert exactly the furniture shown in image 1 into image 2 and discard the source photo's surroundings.
PRODUCT GEOMETRY IS THE TOP PRIORITY. Use the furniture in image 1 as a geometric template. Preserve the outside silhouette, width relative to height and depth, and the relative positions of legs, arms, seat, back and joints. For a bench, preserve the overall width-to-height ratio, the leg spacing, seat depth, arm spacing, and the number and spacing of every slat. Do not widen the bench to fill the composition. Change overall size only with uniform scaling. Match hardware, material, teak colour and grain. Keep the exact number and arrangement of pieces shown. Do not add props, redesign parts or mirror the furniture.
${orientation
    ? 'The user explicitly requests this change to product orientation: ' + orientation + '. Preserve all other design details.'
    : 'Preserve the furniture viewpoint exactly as photographed: the same facing direction, camera elevation, visible sides and foreshortening. Adapt the scene perspective to fit the product angle if needed. Do not rotate the product to fit the scene.'}
${backgroundDirection} ${position} ${scale} Leave extra space around the furniture if needed to preserve its proportions.
Rest every visible foot on the same ground plane. Integrate the product with natural light and realistic edge detail. ${lockGroundShadows ? 'Show soft, scene-matched contact shadows directly under the feet and a consistent cast shadow.' : 'Keep shadows subtle and consistent with the scene.'} Keep the gaps between slats open to the new background. Output the finished photograph.` },
        ],
      };
    } else if (reference?.source) {
      const { data, mimeType } = parseDataUrl(reference.source);
      contents = {
        parts: [
          { inlineData: { data, mimeType } },
          {
            text: `Create an empty photograph from a clearly different spot in this same garden: ${reference.viewpoint} Keep the same property, planting style, materials, weather and time of day. Show a visibly different foreground, sightline and backdrop that fit the property. Avoid reusing the original composition. ${plateInstructions}`,
          },
        ],
      };
    } else {
      contents = `Generate one photorealistic, empty background plate for furniture catalogue photography.\nEnvironment: ${description}. ${plateInstructions}`;
    }

    const response = await getGenAIClient().models.generateContent({
      model: IMAGE_MODEL_NAME,
      contents,
      config: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '4:3', imageSize } },
    });

    const image = response.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data)?.inlineData;
    if (!image?.data) {
      res.status(502).json({ error: 'No background was returned. Try generating the scene again.' });
      return;
    }

    res.json({
      dataUrl: `data:${image.mimeType || 'image/png'};base64,${image.data}`,
    });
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
