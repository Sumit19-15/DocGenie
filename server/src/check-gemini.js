import { GoogleGenAI } from '@google/genai';
import { config } from './config.js';

if (!config.geminiKey) {
  console.error('Set GEMINI_API_KEY in .env before testing Gemini.');
  process.exitCode = 1;
} else {
  try {
    const client = new GoogleGenAI({ apiKey: config.geminiKey, httpOptions: { timeout: 20_000 } });
    const response = await client.models.generateContent({
      model: config.geminiModel, contents: 'Return status ok as JSON.',
      config: { responseMimeType: 'application/json', responseJsonSchema: {
        type: 'object', required: ['status'], properties: { status: { type: 'string' } },
      } },
    });
    if (JSON.parse(response.text).status !== 'ok') throw new Error('Unexpected test result.');
    console.log(`Gemini structured-output request succeeded using ${config.geminiModel}.`);
  } catch (error) {
    console.error(`Gemini test failed (${error.status || error.name}). Check the configured model, key and quota.`);
    process.exitCode = 1;
  }
}
