import { generateOriginal, describeScene } from './services/originalGenerate.ts';
import { finalImage } from './services/modelResponse.ts';
import { generateOpenAI } from './services/openaiGenerate.ts';
import path from 'node:path';
import express from 'express';
import { GoogleGenAI } from '@google/genai';
import type { FurnitureInsertion } from './types.ts';

const app = express();
app.use(express.json({ limit: '50mb' }));

const IMAGE_MODEL_NAME = 'gemini-nano-banana-2.1';
const TEXT_MODEL_NAME = 'gemini-4-hydrogen';

// Both generation and review use the individual product photo as the framing reference.
const compositionRules = `Identify whether the first photograph shows a complete product or an intentional crop.
For a partial product or detail shot, preserve this exact crop. Keep the same parts crossing the same edges at similar positions. Keep everything outside the frame out of sight. Never pull back to complete a piece, centre a detail, straighten a diagonal rail or reveal extra arms, feet or slats. Preserve the amount of space above and below the subject, the focus plane and the original depth of field. An angled view down onto a seat must retain its downward perspective.
For a complete product or set, choose a fresh position and scale that fit the usable ground. Move the whole group further into the scene and reduce it uniformly when needed. Leave visible ground around it. Preserve the arrangement, proportions and relative sizes. Keep foreground foliage outside the product outline. All visible supports must meet the same ground plane at their respective depths.
Only an explicit request to reframe a detail overrides its crop. A change of garden viewpoint applies to the surroundings. Emphasis on an already visible detail keeps the original crop.`;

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
    const { engine = 'original', description, speed = 'turbo', reference, furniture, aspectRatio: requestedRatio, openai } = req.body as {
      engine?: string;
      description?: string;
      speed?: 'turbo' | 'studio' | 'ultra';
      reference?: { source: string; viewpoint: string; inspiration?: boolean; instructions?: string };
      furniture?: FurnitureInsertion;
      aspectRatio?: string;
      openai?: { model?: string; quality?: string };
    };

    if (!description && !reference?.source) {
      res.status(400).json({ error: 'A scene description or reference image is required.' });
      return;
    }

    const sizeMap: Record<string, string> = { turbo: '1K', studio: '2K', ultra: '4K' };
    const imageSize = sizeMap[speed] || '1K';
    const allowedRatios = ['1:1', '3:2', '2:3', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9'];
    const ratio = furniture?.aspectRatio || requestedRatio;
    const aspectRatio = ratio && allowedRatios.includes(ratio) ? ratio : '4:3';
    if (engine !== 'current' && !furniture?.backgroundOnly) {
      const inputs = [furniture?.source, reference?.source, furniture?.mask, furniture?.sceneImage].filter((x): x is string => x !== undefined);
      if ((furniture && !furniture.source) || (reference && !reference.source) ||
          inputs.some(x => typeof x !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/i.test(x))) {
        res.status(400).json({ error: 'Please supply valid product and scene photographs.' });
        return;
      }
      if (engine === 'gpt') {
        const apiKey = process.env.OPENAI_API_KEY;
        if (!apiKey) {
          res.status(400).json({ error: 'GPT Image needs an OpenAI API key. In AI Studio, open Settings, then Secrets, add OPENAI_API_KEY with your key, and try again.' });
          return;
        }
        const out = await generateOpenAI(apiKey, {
          description: description || '', imageSize: imageSize as '1K' | '2K' | '4K', aspectRatio, reference, furniture,
          options: openai,
        });
        res.json({ model: out.model, dataUrl: out.dataUrl, usage: out.usage, size: out.size });
        return;
      }
      const { model, image } = await generateOriginal(getGenAIClient(), {
        engine: engine === 'hybrid' ? 'hybrid' : 'original',
        description: description || '', imageSize, aspectRatio, reference, furniture,
      });
      if (!image?.data) {
        res.status(502).json({ error: 'No photograph returned. Try again or select the previous engine.' });
        return;
      }
      res.json({ model, dataUrl: `data:${image.mimeType || 'image/png'};base64,${image.data}` });
      return;
    }
    const sceneLight = 'Follow explicit lighting and colour requests first. Otherwise preserve the reference scene’s time of day, light direction, contrast and colour palette. Keep deliberate golden glow, warm backlight, haze and luminous highlights when present or requested, including in new views. Avoid adding a default warm filter or neutralising intentional colour.';
    const lawnDetail = 'On lawns, retain the fine irregular texture of short mown turf across light and shade. At the feet, grass and wood share the same focus. Show small overlapping blades, subtle mowing direction and occasional fine dry tips. Preserve texture through cast shadows and let it diminish naturally with distance. Avoid fuzzy mats, smeared patches and repeated tufts.';
    const gardenComposition = 'For garden scenes, compose an intimate photograph from inside the planting. Where appropriate, use a few softly out-of-focus leaves at one edge, a small mown clearing at the subject distance and layered mature planting behind. Let light pick out individual leaves against deeper shade. Keep foreground leaves at the outer edges, clear of the furniture and its feet. Follow the requested setting and lighting.';
    const plateInstructions = 'Imagine the furniture already in its ideal spot and compose from that camera position. Photograph the setting just before the furniture is brought in. Leave enough usable space at the subject distance. Exclude furniture, people, text and placeholders. ' + gardenComposition;

    let contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
    const instructions = reference ? reference.instructions?.trim() || '' : description || '';
    const inspiration = 'Use the location photo as visual inspiration. Imagine standing several metres away in the same place looking in a different direction. Preserve its character, materials, planting, season and light. Compose a visibly new foreground, sightline and backdrop, even for the first image. Follow the written brief for specific changes.';
    const imageDataUrl = /^data:image\/(?:jpeg|png|webp);base64,/i;
    if (furniture && !reference && !furniture.backgroundOnly) {
      if (!imageDataUrl.test(furniture.source)) {
        res.status(400).json({ error: 'A product photograph is required.' });
        return;
      }
      contents = { parts: [
        { inlineData: parseDataUrl(furniture.source) },
        { text: `Replace the surroundings of the photographed furniture with this setting: ${description}
Create one finished photograph. Preserve the exact product design, materials, colours, lettering and number of pieces. Integrate them with natural reflected light and directional shadows.
${compositionRules}
${lawnDetail}
${gardenComposition}
${furniture.orientation ? 'Requested angle: ' + furniture.orientation : ''}` },
      ] };
    } else if (furniture) {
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
Replace all the original surroundings with the new garden. Keep the original furniture footprint clear and match the ground perspective to the feet in image 1. The app will put the original furniture back at the exact same coordinates. If the scene lighting calls for a cast shadow, include a soft, coherent cast shadow aligned to the source furniture footprint. Leave the small contact shadows beneath individual feet for compositing. ${sceneLight} ${instructions} Keep the garden natural and in realistic focus without a glossy or cinematic look. Return only the empty garden with suitable unobstructed ground: no furniture, silhouettes, people, or placeholders. Do not zoom, crop, roll or change the perspective from image 1.`;
      contents = {
        parts: [
          { inlineData: parseDataUrl(furniture.source) },
          { inlineData: parseDataUrl(reference.source) },
          { text: furniture.backgroundOnly ? backgroundOnlyPrompt : `Photograph the furniture from image 1 at the location in image 2. Return one realistic photograph.
${compositionRules}
Preserve all visible product geometry, proportions, construction, hardware, surface finish and grain from photograph 1. Match the number and spacing of visible slats, joints and supports. For tables match the projected depth and width of the top. Keep engraving sharp and identical in wording, case, punctuation, line breaks, letter shapes, spacing, size and angle on the wood.
${orientation ? 'Apply this requested product orientation while retaining the composition as closely as possible: ' + orientation : 'Keep the source camera height, tilt, facing direction and foreshortening.'}
Location guidance: ${backgroundDirection}
For complete sets choose a clear patch large enough for the entire footprint. Place the rear pieces on the receding ground with credible perspective. Preserve fine surface detail from the location wherever it remains visible. For detail shots adapt the setting to the crop. A close-up may show only a small, softly focused part of the garden. Replace the surroundings through every gap. Exclude furniture, lettering and logos from photograph 2. Keep the original focal detail clear.
Use photograph 1 for optical focus. Match where sharpness falls away towards and behind the focal plane. Apply that same falloff to the new surroundings, including every opening between slats. For a full view retain the source depth and natural garden detail. For a partial view match the separation around the visible furniture. For engraving or joinery close-ups keep the focal detail crisp and let the surroundings recede as softly as in the source. Preserve natural differences in focus along angled surfaces.
Use photograph 2 for scene lighting. ${sceneLight}
Make furniture and surroundings share one exposure. Follow the scene's light direction and softness across individual surfaces. Preserve grain, pores and small imperfections. In warm backlight keep the warm edge light, reflected fill and quieter shaded faces. Retain highlight detail and avoid artificial HDR, sharpening halos and plastic smoothing.
Where ground is visible beneath a seat or tabletop, shade it according to the overhead structure even when feet are outside the crop. Match cast shadows to nearby objects. Add tight contact shadows only at visible contact points. On turf let a few blades overlap visible feet. ${lawnDetail}
Customer instructions take priority over suggested garden positions. Empty-scene directions apply to the background only.
${instructions}
Return one integrated photograph.` },
        ],
      };
    } else if (reference?.source) {
      const { data, mimeType } = parseDataUrl(reference.source);
      contents = {
        parts: [
          { inlineData: { data, mimeType } },
          {
            text: reference.inspiration
              ? `${inspiration} Customer brief: ${instructions}. Create the empty setting only. ${sceneLight} Reserve product and engraving instructions for later insertion. Remove all existing furniture and text. ${plateInstructions}`
              : `Create an empty photograph from a clearly different spot in this same garden: ${reference.viewpoint} Keep the same property, planting style, materials, weather and time of day. Show a visibly different foreground, sightline and backdrop that fit the property. Avoid reusing the original composition. ${sceneLight} ${plateInstructions}`,
          },
        ],
      };
    } else {
      contents = `Photograph a location for a furniture editorial.\nEnvironment: ${description}. Honour the requested lighting, colour treatment and atmosphere, including intentional golden glow. For an outdoor scene with unspecified light, use low side sunlight with natural shade and gentle highlights. ${plateInstructions}`;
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
      const image = finalImage(response);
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
            `Compare the first source photo with the second edited photo using these rules:
${compositionRules}
For partial or detail shots reject expansion to a whole product, materially shifted crops, changed rail slopes or lost focal details. Check visible product engraving for changed or missing lettering, including case and position. Check visible proportions, tabletop depth, leg spacing and construction. Ignore new surroundings, natural relighting and small rendering differences. Judge only visible features and accept intentional cropping.
For complete products accept repositioning and uniform scale changes. Reject clearly floating supports, implausible ground contact or foreground plants obscuring significant parts of the product. Allow natural overlap within the set and a few blades at the feet.
Allow explicit product framing or orientation changes in the customer brief: ${instructions}
Requested product angle: ${furniture.orientation?.trim() || 'match source'}
Reply with exactly PASS if acceptable, or FIX: followed by a concrete correction. For framing errors identify which edge crossings, scale or angle to restore.`,
          ],
        });
        const verdict = review.text?.trim() || '';
        if (verdict !== 'PASS') {
          correction = /^FIX:\s*(\S[\s\S]*)$/i.exec(verdict)?.[1]?.slice(0, 450) || '';
          if (!correction || attempt === 1) {
            res.status(422).json({ error: correction ? 'The second image still differs from the source. ' + correction : 'Could not verify the framing and product details. Please retry this item.' });
            return;
          }
          if (typeof contents !== 'object' || Array.isArray(contents) || !('parts' in contents) || !contents.parts) {
            throw new Error('Missing product references for retry.');
          }
          contents.parts.push({ text: 'Correct this issue identified in the previous attempt, using the original furniture photo: ' + correction });
          continue;
        }
      }
      res.json({ model: IMAGE_MODEL_NAME, dataUrl: `data:${image.mimeType || 'image/png'};base64,${image.data}` });
      return;
    }
  } catch (err: unknown) {
    const error = err as { message?: string; status?: number };
    const status = typeof error?.status === 'number' && error.status >= 400 ? error.status : 500;
    console.error('Scene generation failed:', error);
    res.status(status).json({ error: error?.message || 'Failed to generate scene.' });
  }
});

app.post('/api/scene/describe', async (req, res) => {
  try {
    const { image } = req.body as { image?: string };
    if (!image || !/^data:image\/(jpeg|png|webp);base64,/i.test(image)) {
      res.status(400).json({ error: 'A photograph is required.' });
      return;
    }
    const description = await describeScene(getGenAIClient(), image);
    if (!description) {
      res.status(502).json({ error: 'The scene could not be described. Please try again.' });
      return;
    }
    res.json({ description });
  } catch (err) {
    console.error('Scene description failed:', err);
    const e = err as { status?: number; message?: string };
    res.status(e.status && e.status >= 400 && e.status < 600 ? e.status : 500).json({ error: e.message || 'The scene could not be described.' });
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

    const systemInstruction = `Write one short British English filename for this finished furniture photograph.
Start with the specific product type and recognisable design or material. Add a distinctive visible feature of this particular scene, such as a lavender border, stone terrace or shaded lawn. Use the suggested emphasis only when visible. For a detail shot name the visible detail. Never transcribe personal engravings, invent dimensions or include generic marketing words. Return only 5 to 10 lowercase words joined with hyphens, without an extension.`;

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
        `Suggested emphasis: ${prompt || 'setting'}. Describe the supplied image.`,
      ],
      config: {
        systemInstruction,
      },
    });

    const text = result.text || '';
    const keywords = text
      .trim()
      .toLowerCase()
      .replace(/\.(webp|png|jpe?g)\b/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .split('-')
      .filter(Boolean)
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

