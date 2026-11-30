/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * GEMINI LIVE CONNECTION POOL & STANDBY SOCKET ROTATOR
 * Keeps authenticated Gemini Live WebSockets open 24/7.
 * Rotates standby sockets in the background at minute 8-9 while IDLE so calls never hit a TTL drop.
 */

import { PrewarmedGeminiPool, PrewarmedSession } from './prewarmed-gemini-pool.ts';

export const GeminiLivePool = PrewarmedGeminiPool;
export type { PrewarmedSession };
