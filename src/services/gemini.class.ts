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
   * Robust PDF parsing that handles all possible module export patterns.
   */
  private async parsePdf(filePath: string): Promise<string> {
    try {
      const pdfParse = require('pdf-parse');
      const dataBuffer = fs.readFileSync(filePath);

      let data;
      // Try every possible invocation pattern for this module
      if (typeof pdfParse === 'function') {
        data = await pdfParse(dataBuffer);
      } else if (pdfParse.default && typeof pdfParse.default === 'function') {
        data = await pdfParse.default(dataBuffer);
      } else if (pdfParse.PDFParse && typeof pdfParse.PDFParse === 'function') {
        data = await pdfParse.PDFParse(dataBuffer);
      } else {
        const fallback = pdfParse.default || pdfParse;
        if (typeof fallback === 'function') {
          data = await fallback(dataBuffer);
        } else {
          console.warn("[GeminiService] All pdf-parse patterns failed, keys:", Object.keys(pdfParse));
          throw new Error("pdf-parse is not a function");
        }
      }
      return data.text || '';
    } catch (error: any) {
      console.error("[GeminiService] PDF Parse Error:", error.message);
      // Failsafe: basic string extraction if pdf-parse fails completely
      const raw = fs.readFileSync(filePath).toString('ascii').replace(/[^\x20-\x7E\n]/g, ' ');
      return raw;
    }
  }

  /**
   * Local Keyword-based search to bypass embedding/vector failures.
   */
  async localSearch(query: string, filePath: string, limit: number = 10): Promise<string> {
    try {
      console.log(`[GeminiService] Performing local keyword search for: "${query}"`);
      const text = await this.parsePdf(filePath);
      const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 5);

      const keywords = query.toLowerCase().split(/\s+/).filter(k => k.length > 3);

      // Simple scoring based on keyword frequency in lines
      const scoredLines = lines.map(line => {
        let score = 0;
        const lowerLine = line.toLowerCase();
        keywords.forEach(k => {
          if (lowerLine.includes(k)) score += 1;
        });
        return { line, score };
      });

      const bestLines = scoredLines
        .filter(sl => sl.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(sl => sl.line);

      console.log(`[GeminiService] Local search found ${bestLines.length} relevant lines.`);
      return bestLines.join('\n');
    } catch (error: any) {
      console.error("[GeminiService] Local search failed:", error.message);
      return "";
    }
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
      const extractedText = await this.parsePdf(filePath);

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
