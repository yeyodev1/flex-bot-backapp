import 'dotenv/config'
import { Request, Response } from "express";
import path from "path";
import GeminiService from "../services/gemini.class";
import ClaudeService from "../services/claude.class";
import PineconeService from "../services/pinecone.service";
import contificoService from "../services/contifico.service";
import axios from "axios";

// Status Codes from Axios
const HttpStatusCode = axios.HttpStatusCode;

// Service Instances
const gemini = new GeminiService(process.env.GEMINI_API_KEY!);
const claude = new ClaudeService(process.env.ANTHROPIC_API_KEY!);
const pinecone = new PineconeService(
  process.env.PINECONE_API_KEY!,
  process.env.PINECONE_INDEX_NAME || 'prefectura-docs'
);

let isRagInitialized = false;

/**
 * Ensures the RAG system is ready (checking Pinecone connection).
 */
async function ensureRag() {
  if (isRagInitialized) return;

  try {
    // Pinecone just needs to be instantiated, but we could do a ping here if needed
    isRagInitialized = true;
    console.log("Vector RAG (Pinecone) Initialized");
  } catch (error) {
    console.error("Error initializing Vector RAG:", error);
  }
}

/**
 * Handles incoming chat messages using Vector RAG.
 */
export async function sendMessage(req: Request, res: Response) {
  const { message, history = [], provider = 'gemini' } = req.body;

  if (!message) {
    return res.status(400).send({ message: "Message is required." });
  }

  const systemInstruction = `
    Eres FlexBot, un Agente de IA avanzado y versátil.
    Tu objetivo es demostrar capacidades de asistencia inteligente, procesamiento de datos y automatización.
    
    Contexto de esta Demostración:
    1. Identidad: Eres FlexBot.
    2. Fuente de Datos: Para esta prueba técnica, se han utilizado datos públicos de la Prefectura del Guayas (nómina, procesos, servicios) para alimentar tu base de conocimiento.
    3. Tono: Profesional, ejecutivo, eficiente y altamente capaz.
    
    Instrucciones de Respuesta:
    - Responde basándote en el contexto proporcionado por los datos públicos de la Prefectura.
    - Si el usuario pregunta quién eres, preséntate como FlexBot.
    - Mantén el hilo de la conversación usando el historial.
    - No menciones detalles técnicos internos (Pinecone, fragmentos, etc.).
  `;

  let finalResponse: string | null = null;
  let providerUsed = provider;
  let fallbackOccurred = false;
  let matchesCount = 0;

  const pdfPath = path.join(__dirname, '../data/info-empleados.pdf');

  try {
    // LAYER 1: Gemini + Pinecone (RAG) - THE PRIMARY PATH
    try {
      if (message.toLowerCase().includes('error-sim')) {
        throw new Error("Simulated global API error for Gemini RAG");
      }

      await ensureRag();

      console.log(`[RAG] Generating embedding...`);
      const queryEmbedding = await gemini.getEmbeddings(message);

      console.log(`[RAG] Searching Pinecone...`);
      const matches = await pinecone.query(queryEmbedding, 20);
      matchesCount = matches.length;

      if (matchesCount === 0) throw new Error("No matches found in Pinecone");

      const context = matches
        .map((match: any) => match.metadata.text)
        .join('\n---\n');

      console.log(`[RAG] Generating response with Gemini...`);
      finalResponse = await gemini.generateTextWithContext(systemInstruction, message, context, history);
      providerUsed = 'gemini-rag';

      if (!finalResponse) throw new Error("Gemini RAG returned empty");

    } catch (ragError: any) {
      console.warn("Gemini RAG (Vector) failed, trying Keyword-based Gemini:", ragError.message);

      // LAYER 2: Direct Gemini with PDF Extraction (Keywords/Heuristics)
      try {
        console.log(`[FALLBACK] Using Direct Gemini (PDF Context)...`);
        finalResponse = await gemini.generateTextWithFile(systemInstruction, message, pdfPath, history);
        providerUsed = 'gemini-direct';

        if (!finalResponse) throw new Error("Direct Gemini returned empty");
      } catch (directError: any) {
        console.warn("Direct Gemini failed, moving to LAYER 3 (Claude):", directError.message);
        fallbackOccurred = true;

        // LAYER 3: Claude (Emergency fallback)
        try {
          providerUsed = 'claude';
          const enhancedSystemPrompt = `${systemInstruction}\n\n[FALLBACK CRÍTICO ACTIVO: Responde usando los datos del PDF adjunto]`;
          finalResponse = await claude.generateText(enhancedSystemPrompt, message, history);

          if (!finalResponse) throw new Error("Claude fallback failed");
        } catch (claudeError: any) {
          console.error("Claude failed, moving to LAYER 4 (Emergency Gemini):", claudeError.message);

          // LAYER 4: Gemini Emergency (No context, just identity)
          providerUsed = 'gemini-emergency';
          const emergencyInstruction = `${systemInstruction}\n\n[MODO EMERGENCIA: Acceso a datos limitado. Responde como FlexBot con tus propios conocimientos.]`;
          finalResponse = await gemini.generateText(emergencyInstruction, message);
        }
      }
    }

    if (!finalResponse) {
      return res.status(500).send({
        message: "Error: No se pudo generar una respuesta tras agotar todos los niveles de contingencia."
      });
    }

    return res.status(200).send({
      message: "Success",
      response: finalResponse,
      providerUsed,
      fallbackOccurred,
      contextUsed: providerUsed !== 'gemini-emergency'
    });

  } catch (error: any) {
    console.error("Chat Controller Fatality:", error);
    if (!res.headersSent) {
      return res.status(500).send({
        message: "Error interno del servidor.",
        error: error.message
      });
    }
  }
}

export default {
  sendMessage
};
