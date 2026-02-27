import { GoogleGenerativeAI } from "@google/generative-ai";
import { EventEmitter } from "node:events";
import path from "node:path";
import fs from "node:fs";

/**
 * GeminiService Class
 * Handles interactions with Google's Gemini AI models using the standard SDK.
 */
class GeminiService extends EventEmitter {
  private genAI: GoogleGenerativeAI;
  private isInitialized: boolean = false;
  private cachePath: string;

  constructor(apiKey: string) {
    super();

    if (!apiKey || apiKey.length === 0) {
      throw new Error("GEMINI_API_KEY is missing");
    }

    this.genAI = new GoogleGenerativeAI(apiKey);
    this.cachePath = path.resolve(process.cwd(), "../../flex-bot-frontapp/.cache/.gemini_cache.json");
  }

  /**
   * Generates content using context provided (Vector RAG style) with History support.
   */
  async generateTextWithContext(systemInstruction: string, userMessage: string, context: string, history: any[] = [], model: string = "gemini-flash-latest"): Promise<string | null> {
    try {
      const generativeModel = this.genAI.getGenerativeModel({
        model: model,
        systemInstruction: systemInstruction
      });

      // Format history and ensure it starts with a 'user' role
      let rawHistory = history.map(h => ({
        role: h.role === 'user' ? 'user' : 'model',
        parts: [{ text: h.content }]
      }));

      // 1. Gemini SDK requires history to start with 'user'
      const firstUserIndex = rawHistory.findIndex(m => m.role === 'user');
      if (firstUserIndex !== -1) {
        rawHistory = rawHistory.slice(firstUserIndex);
      } else {
        rawHistory = [];
      }

      // 2. Gemini SDK requires alternating roles (user, model, user, model)
      const chatHistory: any[] = [];
      for (const msg of rawHistory) {
        if (chatHistory.length > 0 && chatHistory[chatHistory.length - 1].role === msg.role) {
          // Merge consecutive messages from same role
          chatHistory[chatHistory.length - 1].parts[0].text += `\n${msg.parts[0].text}`;
        } else {
          chatHistory.push(msg);
        }
      }

      const chat = generativeModel.startChat({
        history: chatHistory,
      });

      const fullPrompt = `Contexto Recuperado:\n${context}\n\nPregunta: ${userMessage}`;

      const result = await chat.sendMessage(fullPrompt);
      const response = await result.response;
      return response.text();
    } catch (error: any) {
      console.error(`[GeminiService] Error generating content with context:`, error.message || error);
      return null;
    }
  }

  /**
   * Generates embeddings for a given text.
   */
  async getEmbeddings(text: string): Promise<number[]> {
    try {
      // Priority: text-embedding-004, Fallback: embedding-001 or models/text-embedding-004
      const modelName = "text-embedding-004";
      const model = this.genAI.getGenerativeModel({ model: modelName });
      const result = await model.embedContent(text);
      return result.embedding.values;
    } catch (error: any) {
      console.warn(`[GeminiService] Failed with text-embedding-004, trying fallback...`);
      try {
        const fallbackModel = this.genAI.getGenerativeModel({ model: "models/text-embedding-004" });
        const result = await fallbackModel.embedContent(text);
        return result.embedding.values;
      } catch (fallbackError) {
        console.error("[GeminiService] All embedding models failed:", fallbackError);
        throw fallbackError;
      }
    }
  }

  /**
   * Compatibility method for older multimodal approach.
   */
  async generateText(systemInstruction: string, userMessage: string, model: string = "gemini-flash-latest"): Promise<string | null> {
    try {
      const generativeModel = this.genAI.getGenerativeModel({
        model: model,
        systemInstruction: systemInstruction
      });

      const result = await generativeModel.generateContent(userMessage);
      const response = await result.response;
      return response.text();
    } catch (error: any) {
      console.error(`[GeminiService] Error generating content with ${model}:`, error.message || error);
      return null;
    }
  }

  /**
   * Direct PDF Fallback for Gemini.
   * Extracts text from PDF and sends it as context to Gemini without using Vector RAG.
   */
  async generateTextWithFile(systemInstruction: string, userMessage: string, filePath: string, history: any[] = []): Promise<string | null> {
    try {
      const pdf = require('pdf-parse');
      const dataBuffer = fs.readFileSync(filePath);

      let data;
      if (typeof pdf === 'function') {
        data = await pdf(dataBuffer);
      } else if (pdf.default && typeof pdf.default === 'function') {
        data = await pdf.default(dataBuffer);
      } else if (typeof pdf === 'object' && pdf !== null) {
        // Some versions/environments export it as an object with a default property or similar
        const func = pdf.default || pdf;
        if (typeof func === 'function') {
          data = await func(dataBuffer);
        } else {
          throw new Error("pdf-parse is not a function");
        }
      } else {
        throw new Error("pdf-parse load failed");
      }

      const extractedText = data.text;

      if (!extractedText || extractedText.length < 10) {
        throw new Error("No significant text extracted from PDF");
      }

      console.log(`[GeminiService] Extracted ${extractedText.length} characters from PDF for direct context.`);

      // Use a sub-slice of the text if it's too large
      const context = extractedText.substring(0, 50000);

      return await this.generateTextWithContext(systemInstruction, userMessage, context, history);
    } catch (error: any) {
      console.error(`[GeminiService] Error in direct PDF fallback:`, error.message || error);
      return null;
    }
  }

  /**
   * Placeholder for file initialization (not strictly needed for Vector RAG but kept for compatibility).
   */
  async initializeFile(filePath: string): Promise<void> {
    this.isInitialized = true;
    console.log("[GeminiService] Vector Mode Initialized (PDF handled via Pinecone).");
  }
}






export default GeminiService;
