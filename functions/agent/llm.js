'use strict';

const { GoogleGenAI } = require('@google/genai');

// Newest stable (no "-preview", no "-latest") Flash id listed in the
// @google/genai 3.6.x docs/type definitions. Re-check against the Vertex AI
// model list in the target project before deploying.
const MODEL_ID = 'gemini-3.8-flash';
const TEMPERATURE = 0.3;
// Stable Gemini embedding model; 768 dims keeps Firestore vectors small.
const EMBED_MODEL_ID = 'gemini-embedding-001';
const EMBED_DIM = 768;

/**
 * Thin wrapper over the Gemini API.
 * With `apiKey` it uses the Gemini Developer API (Google AI Studio key);
 * without it, Vertex AI with Application Default Credentials.
 * generate() -> {text, functionCalls: [{name, args, thoughtSignature?}], usage}.
 * `options.signal` (AbortSignal) aborts the HTTP request.
 */
function createLlm({
  apiKey,
  project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT,
  location = 'us-central1',
} = {}) {
  const ai = apiKey
    ? new GoogleGenAI({ apiKey })
    : new GoogleGenAI({ vertexai: true, project, location });

  return {
    /** Embedding vector (EMBED_DIM numbers) of `text`; taskType per Gemini docs. */
    async embed(text, taskType = 'SEMANTIC_SIMILARITY') {
      const response = await ai.models.embedContent({
        model: EMBED_MODEL_ID,
        contents: text,
        config: { outputDimensionality: EMBED_DIM, taskType },
      });
      const values = response.embeddings?.[0]?.values;
      if (!Array.isArray(values) || values.length !== EMBED_DIM) throw new Error('bad_embedding');
      return values;
    },

    async generate({ systemInstruction, contents, tools, json }, options = {}) {
      const config = { systemInstruction, temperature: TEMPERATURE };
      if (json) config.responseMimeType = 'application/json';
      if (tools && tools.length > 0) config.tools = [{ functionDeclarations: tools }];
      if (options.signal) config.abortSignal = options.signal;

      const response = await ai.models.generateContent({ model: MODEL_ID, contents, config });

      // Read function calls from the parts so thought signatures (required by
      // thinking models when the call is replayed) are preserved.
      const parts = response.candidates?.[0]?.content?.parts || [];
      const functionCalls = [];
      let text = '';
      for (const p of parts) {
        if (p.functionCall) {
          const fc = { name: p.functionCall.name, args: p.functionCall.args || {} };
          if (p.thoughtSignature) fc.thoughtSignature = p.thoughtSignature;
          functionCalls.push(fc);
        } else if (typeof p.text === 'string' && !p.thought) {
          text += p.text;
        }
      }
      const usage = response.usageMetadata || {};
      return {
        text: text.length > 0 ? text : null,
        functionCalls,
        // Thinking tokens are billed as output.
        usage: {
          inputTokens: usage.promptTokenCount || 0,
          outputTokens: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0),
        },
      };
    },
  };
}

module.exports = { createLlm, MODEL_ID, EMBED_MODEL_ID, EMBED_DIM };
