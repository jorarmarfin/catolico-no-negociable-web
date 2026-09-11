import { create } from 'zustand';
import { PUBLIC_API_URL } from 'astro:env/client';

export type AssistantConfidence = 'high' | 'medium' | 'low' | 'insufficient';

/**
 * El backend solo devuelve {article_id, similarity} por fuente (sin
 * title/slug — no hay endpoint público para resolver un artículo por id
 * numérico), así que no podemos enlazar directo a la fuente en el chat.
 */
export interface AssistantSource {
  article_id: number;
  similarity: number;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  confidence?: AssistantConfidence;
  sourceCount?: number;
  isError?: boolean;
}

interface ChatState {
  isOpen: boolean;
  messages: ChatMessage[];
  isLoading: boolean;
  open: () => void;
  close: () => void;
  toggle: () => void;
  sendMessage: (text: string) => Promise<void>;
}

const MIN_QUESTION_LENGTH = 5;
const MAX_QUESTION_LENGTH = 500;

const INSUFFICIENT_REPLY =
  'No tengo información suficiente en el sitio para responder eso con certeza. Prueba a preguntarlo de otra forma o explora los temas del sitio.';
const GENERIC_ERROR_REPLY = 'No pude procesar tu pregunta en este momento. Intenta de nuevo en unos minutos.';
const RATE_LIMIT_REPLY = 'Has hecho muchas preguntas en poco tiempo. Espera un momento antes de intentar de nuevo.';
const TOO_SHORT_OR_LONG_REPLY = 'Escribe una pregunta de entre 5 y 500 caracteres.';

/**
 * Llamada directa al backend desde el navegador (no pasa por un proxy de
 * Astro). Este endpoint es público (sin token de servicio) y el backend lo
 * limita a 15/hora por IP; si lo proxyáramos por el servidor de Astro, todos
 * los visitantes del sitio compartirían el mismo IP frente al backend y
 * agotarían el límite entre todos casi de inmediato. Llamando directo, cada
 * visitante consume su propio cupo.
 */
async function askAssistant(question: string): Promise<{
  answer: string;
  confidence: AssistantConfidence;
  sources: AssistantSource[];
}> {
  const response = await fetch(`${PUBLIC_API_URL}/assistant/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ question })
  });

  if (response.status === 429) {
    throw new Error('rate_limited');
  }

  if (!response.ok) {
    throw new Error(`assistant_error_${response.status}`);
  }

  return response.json();
}

export const useChatStore = create<ChatState>((set) => ({
  isOpen: false,
  messages: [],
  isLoading: false,

  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false }),
  toggle: () => set((state) => ({ isOpen: !state.isOpen })),

  sendMessage: async (text) => {
    const trimmed = text.trim();
    if (!trimmed) return;

    const userMessage: ChatMessage = { id: crypto.randomUUID(), role: 'user', text: trimmed };
    set((state) => ({ messages: [...state.messages, userMessage] }));

    if (trimmed.length < MIN_QUESTION_LENGTH || trimmed.length > MAX_QUESTION_LENGTH) {
      set((state) => ({
        messages: [
          ...state.messages,
          { id: crypto.randomUUID(), role: 'assistant', text: TOO_SHORT_OR_LONG_REPLY, isError: true }
        ]
      }));
      return;
    }

    set({ isLoading: true });

    try {
      const result = await askAssistant(trimmed);

      const assistantMessage: ChatMessage =
        result.confidence === 'insufficient'
          ? { id: crypto.randomUUID(), role: 'assistant', text: INSUFFICIENT_REPLY, confidence: result.confidence }
          : {
              id: crypto.randomUUID(),
              role: 'assistant',
              text: result.answer,
              confidence: result.confidence,
              sourceCount: result.sources.length
            };

      set((state) => ({ messages: [...state.messages, assistantMessage] }));
    } catch (error) {
      const text = error instanceof Error && error.message === 'rate_limited' ? RATE_LIMIT_REPLY : GENERIC_ERROR_REPLY;
      set((state) => ({
        messages: [...state.messages, { id: crypto.randomUUID(), role: 'assistant', text, isError: true }]
      }));
    } finally {
      set({ isLoading: false });
    }
  }
}));
