import {
  getAllowedOrigins,
  isOriginAllowed,
  isValidRoomName,
} from './security.config';

describe('SecurityConfig', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.CORS_ORIGINS;
    delete process.env.FRONTEND_URL;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('deve usar http://localhost:3000 por padrão fora de produção', () => {
    process.env.NODE_ENV = 'test';
    expect(getAllowedOrigins()).toEqual(['http://localhost:3000']);
  });

  it('deve falhar fechado (lista vazia) em produção sem CORS_ORIGINS ou FRONTEND_URL', () => {
    process.env.NODE_ENV = 'production';
    expect(getAllowedOrigins()).toEqual([]);
    expect(isOriginAllowed('http://localhost:3000')).toBe(false);
  });

  it('deve normalizar múltiplas origens em CORS_ORIGINS e validar corretamente', () => {
    process.env.NODE_ENV = 'production';
    process.env.CORS_ORIGINS =
      'https://app.recflights.com/, https://admin.recflights.com ';

    expect(getAllowedOrigins()).toEqual([
      'https://app.recflights.com',
      'https://admin.recflights.com',
    ]);
    expect(isOriginAllowed('https://app.recflights.com')).toBe(true);
    expect(isOriginAllowed('https://evil.attacker.com')).toBe(false);
    expect(isOriginAllowed(undefined)).toBe(true);
  });

  it('deve validar nomes de salas WebSocket permitidos e rejeitar arbitrários', () => {
    expect(isValidRoomName('rec:live')).toBe(true);
    expect(isValidRoomName('flight:GLO1234')).toBe(true);
    expect(isValidRoomName('flight:TAM-3087')).toBe(true);

    expect(isValidRoomName('')).toBe(false);
    expect(isValidRoomName('admin:all')).toBe(false);
    expect(isValidRoomName('flight:../../etc')).toBe(false);
    expect(isValidRoomName('flight:A')).toBe(false);
    expect(isValidRoomName(null)).toBe(false);
    expect(isValidRoomName({ room: 'rec:live' })).toBe(false);
  });
});
