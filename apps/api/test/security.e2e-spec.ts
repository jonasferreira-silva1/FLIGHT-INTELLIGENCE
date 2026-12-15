import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import * as request from 'supertest';
import { io } from 'socket.io-client';
import { AppController } from '../src/app.controller';
import { AppService } from '../src/app.service';
import { FlightsController } from '../src/flights/flights.controller';
import { FlightsService } from '../src/flights/flights.service';
import { FlightsGateway } from '../src/flights/flights.gateway';
import { configureAppSecurity } from '../src/security/security.config';

describe('API Security Hardening (E2E - SEC-001 & SEC-006)', () => {
  let app: INestApplication;
  let serverPort: number;
  const originalFrontendUrl = process.env.FRONTEND_URL;

  beforeAll(async () => {
    process.env.FRONTEND_URL = 'https://rec-flight.vercel.app';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot([
          {
            name: 'default',
            ttl: 60000,
            limit: 6,
          },
        ]),
      ],
      controllers: [AppController, FlightsController],
      providers: [
        AppService,
        FlightsGateway,
        {
          provide: FlightsService,
          useValue: {
            getFlights: jest.fn().mockResolvedValue([]),
            getLiveFlights: jest.fn().mockResolvedValue([]),
            getLivePositions: jest.fn().mockResolvedValue([]),
            getFlightById: jest.fn().mockResolvedValue({}),
            getFlightStates: jest.fn().mockResolvedValue([]),
            getFlightPrediction: jest.fn().mockResolvedValue({}),
          },
        },
        {
          provide: APP_GUARD,
          useClass: ThrottlerGuard,
        },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureAppSecurity(app);
    await app.listen(0);

    const addr = app.getHttpServer().address();
    serverPort = typeof addr === 'string' ? parseInt(addr, 10) : addr.port;
  });

  afterAll(async () => {
    if (originalFrontendUrl === undefined) {
      delete process.env.FRONTEND_URL;
    } else {
      process.env.FRONTEND_URL = originalFrontendUrl;
    }
    await app.close();
  });

  it('deve enviar cabeçalhos defensivos do Helmet e ocultar X-Powered-By', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('deve permitir origem configurada em CORS e bloquear origem não autorizada', async () => {
    const allowedRes = await request(app.getHttpServer())
      .get('/health')
      .set('Origin', 'https://rec-flight.vercel.app')
      .expect(200);
    expect(allowedRes.headers['access-control-allow-origin']).toBe(
      'https://rec-flight.vercel.app',
    );

    const blockedRes = await request(app.getHttpServer())
      .get('/health')
      .set('Origin', 'https://evil.attacker.example')
      .expect(200);
    expect(blockedRes.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('deve rejeitar parâmetro :id que não seja UUID válido com 400 Bad Request', async () => {
    await request(app.getHttpServer())
      .get('/flights/nao-eh-uuid-valido')
      .expect(400);
  });

  it('deve bloquear origem não autorizada no handshake WebSocket e rejeitar sala arbitrária', async () => {
    const url = `http://localhost:${serverPort}`;

    // 1. Handshake com Origin malicioso deve falhar
    await expect(
      new Promise<void>((resolve, reject) => {
        const evilSocket = io(url, {
          transports: ['polling', 'websocket'],
          extraHeaders: { origin: 'https://evil.attacker.example' },
          reconnection: false,
        });
        evilSocket.on('connect', () => {
          evilSocket.disconnect();
          reject(new Error('Não deveria permitir conexão de origem bloqueada'));
        });
        evilSocket.on('connect_error', (err) => {
          evilSocket.disconnect();
          resolve();
          void err;
        });
      }),
    ).resolves.toBeUndefined();

    // 2. Cliente autorizado não pode entrar em sala fora do padrão permitido
    await new Promise<void>((resolve, reject) => {
      const validSocket = io(url, {
        transports: ['websocket'],
        extraHeaders: { origin: 'https://rec-flight.vercel.app' },
        reconnection: false,
      });
      validSocket.on('connect', () => {
        validSocket.emit('join:room', { room: 'admin:secret' }, (ack: any) => {
          validSocket.disconnect();
          try {
            expect(ack.status).toBe('error');
            resolve();
          } catch (e) {
            reject(e);
          }
        });
      });
      validSocket.on('connect_error', (err) => {
        validSocket.disconnect();
        reject(err);
      });
    });
  });

  it('deve aplicar Rate Limiting HTTP retornando 429 Too Many Requests ao exceder limite', async () => {
    // Já consumimos 3 requisições nos testes anteriores (limite = 6); dispara até atingir 429
    let gotTooManyRequests = false;
    for (let i = 0; i < 6; i++) {
      const res = await request(app.getHttpServer()).get('/health');
      if (res.status === 429) {
        gotTooManyRequests = true;
        break;
      }
    }
    expect(gotTooManyRequests).toBe(true);
  });
});
