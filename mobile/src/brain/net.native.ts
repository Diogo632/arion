// No celular: o fetch do Expo, que entrega a resposta aos pedaços (o fetch padrão do React Native só entrega no fim),
// para as respostas do Gemini, do Groq e do PC aparecerem em tempo real.
import { fetch as expoFetch } from 'expo/fetch';

export const streamingFetch = expoFetch as unknown as typeof fetch;
