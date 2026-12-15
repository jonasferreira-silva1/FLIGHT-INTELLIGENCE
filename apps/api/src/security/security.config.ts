import { INestApplication, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';

export const ALLOWED_WS_ROOM_PATTERN =
  /^(rec:live|flight:[A-Za-z0-9_-]{2,16})$/;

/**
 * Extrai a lista explícita de origens autorizadas para CORS a partir de
 * CORS_ORIGINS ou FRONTEND_URL. Em produção sem configuração explícita,
 * adota política Fail-Closed (retorna lista vazia bloqueando origens externas).
 */
export function getAllowedOrigins(): string[] {
  const raw = process.env.CORS_ORIGINS || process.env.FRONTEND_URL || '';
  const parsed = raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (parsed.length > 0) {
    return parsed;
  }

  if (process.env.NODE_ENV === 'production') {
    return [];
  }

  return ['http://localhost:3000'];
}

export function isOriginAllowed(origin?: string): boolean {
  if (!origin) {
    return true;
  }
  const normalized = origin.trim().replace(/\/+$/, '');
  return getAllowedOrigins().includes(normalized);
}

/**
 * Opções de CORS para Express HTTP (retorna false sem erro 500 para origens bloqueadas).
 */
export function buildHttpCorsOptions() {
  return {
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      callback(null, isOriginAllowed(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  };
}

/**
 * Opções de CORS dinâmicas para Socket.io Gateway.
 */
export function buildSocketCorsOptions() {
  return {
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      if (isOriginAllowed(origin)) {
        callback(null, true);
      } else {
        callback(new Error('Origem CORS não autorizada no WebSocket.'), false);
      }
    },
    credentials: true,
  };
}

export function isValidRoomName(room: unknown): room is string {
  return (
    typeof room === 'string' &&
    room.length > 0 &&
    ALLOWED_WS_ROOM_PATTERN.test(room)
  );
}

/**
 * Configura cabeçalhos defensivos (Helmet), CORS restrito e ValidationPipe global.
 */
export function configureAppSecurity(app: INestApplication): void {
  app.use(helmet());
  app.enableCors(buildHttpCorsOptions());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
}
