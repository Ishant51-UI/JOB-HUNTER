import { GoogleGenAI } from '@google/genai';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

/**
 * Returns the configured Gemini model name from GEMINI_MODEL or defaults to gemini-3.5-flash-lite.
 */
export function getGeminiModel() {
  const configured = process.env.GEMINI_MODEL;
  return configured && configured.trim() ? configured.trim() : DEFAULT_GEMINI_MODEL;
}

/**
 * Returns true if a non-placeholder GEMINI_API_KEY is present in the environment.
 */
export function isGeminiConfigured() {
  const apiKey = process.env.GEMINI_API_KEY;
  return Boolean(apiKey && apiKey !== 'your_gemini_api_key_here');
}

/**
 * Creates a configured GoogleGenAI client instance.
 */
export function getGeminiClient() {
  if (!isGeminiConfigured()) {
    throw new Error('GEMINI_API_KEY is missing or unconfigured in .env.');
  }
  return new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
}
