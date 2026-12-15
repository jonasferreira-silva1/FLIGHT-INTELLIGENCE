import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger } from '@nestjs/common';
import {
  buildSocketCorsOptions,
  isValidRoomName,
} from '../security/security.config';

const MAX_WS_CONNECTIONS_PER_IP = Number(
  process.env.MAX_WS_CONNECTIONS_PER_IP || 20,
);
const MAX_WS_EVENTS_PER_WINDOW = Number(
  process.env.MAX_WS_EVENTS_PER_WINDOW || 30,
);
const WS_RATE_WINDOW_MS = 10000;
const MAX_ROOMS_PER_SOCKET = 25;

/**
 * Gateway WebSocket que expõe os eventos do tráfego aéreo e alertas em tempo real.
 * Utiliza o Socket.io com CORS restrito, limite de conexões por IP e validação de salas.
 */
@WebSocketGateway({
  cors: buildSocketCorsOptions(),
})
export class FlightsGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(FlightsGateway.name);
  private readonly connectionsByIp = new Map<string, Set<string>>();
  private readonly socketEventCounts = new Map<
    string,
    { count: number; resetAt: number }
  >();

  // Instância do servidor Socket.io injetada automaticamente pelo NestJS
  @WebSocketServer()
  server: Server;

  private getClientIp(client: Socket): string {
    const forwarded = client.handshake.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim();
    }
    return client.handshake.address || 'unknown';
  }

  private isRateLimited(clientId: string): boolean {
    const now = Date.now();
    const record = this.socketEventCounts.get(clientId);
    if (!record || now > record.resetAt) {
      this.socketEventCounts.set(clientId, {
        count: 1,
        resetAt: now + WS_RATE_WINDOW_MS,
      });
      return false;
    }
    record.count += 1;
    return record.count > MAX_WS_EVENTS_PER_WINDOW;
  }

  /**
   * Chamado automaticamente pelo NestJS sempre que um novo cliente conecta.
   * Impõe limite máximo de conexões simultâneas por endereço IP.
   */
  handleConnection(client: Socket) {
    const ip = this.getClientIp(client);
    const sockets = this.connectionsByIp.get(ip) ?? new Set<string>();
    if (sockets.size >= MAX_WS_CONNECTIONS_PER_IP) {
      this.logger.warn(
        `Limite de conexões WebSocket excedido para IP ${ip}; desconectando ${client.id}.`,
      );
      client.disconnect(true);
      return;
    }

    sockets.add(client.id);
    this.connectionsByIp.set(ip, sockets);
    this.logger.log(`Novo cliente conectado via WebSocket: ${client.id}`);
  }

  /**
   * Chamado automaticamente pelo NestJS quando um cliente desconecta.
   */
  handleDisconnect(client: Socket) {
    const ip = this.getClientIp(client);
    const sockets = this.connectionsByIp.get(ip);
    if (sockets) {
      sockets.delete(client.id);
      if (sockets.size === 0) {
        this.connectionsByIp.delete(ip);
      }
    }
    this.socketEventCounts.delete(client.id);
    this.logger.log(`Cliente desconectado do WebSocket: ${client.id}`);
  }

  /**
   * Permite que um cliente se inscreva em uma sala válida (ex: 'rec:live' ou 'flight:GLO1234')
   */
  @SubscribeMessage('join:room')
  handleJoinRoom(
    @MessageBody() data: { room: string },
    @ConnectedSocket() client: Socket,
  ) {
    if (this.isRateLimited(client.id)) {
      return {
        status: 'error',
        message: 'Limite de eventos WebSocket excedido',
      };
    }

    if (!data || !isValidRoomName(data.room)) {
      return { status: 'error', message: 'Nome da sala inválido' };
    }

    if (
      client.rooms.size >= MAX_ROOMS_PER_SOCKET &&
      !client.rooms.has(data.room)
    ) {
      return {
        status: 'error',
        message: 'Limite máximo de salas atingido',
      };
    }

    client.join(data.room);
    this.logger.debug(
      `Cliente ${client.id} se inscreveu na sala: ${data.room}`,
    );
    return {
      status: 'ok',
      message: `Inscrito com sucesso na sala: ${data.room}`,
    };
  }

  /**
   * Permite que um cliente saia de uma sala anteriormente inscrita
   */
  @SubscribeMessage('leave:room')
  handleLeaveRoom(
    @MessageBody() data: { room: string },
    @ConnectedSocket() client: Socket,
  ) {
    if (this.isRateLimited(client.id)) {
      return {
        status: 'error',
        message: 'Limite de eventos WebSocket excedido',
      };
    }

    if (!data || !isValidRoomName(data.room)) {
      return { status: 'error', message: 'Nome da sala inválido' };
    }

    client.leave(data.room);
    this.logger.debug(`Cliente ${client.id} saiu da sala: ${data.room}`);
    return {
      status: 'ok',
      message: `Saiu com sucesso da sala: ${data.room}`,
    };
  }

  /**
   * Envia uma atualização de estado/posição de voo para os inscritos.
   * Transmite tanto para o feed global ('rec:live') quanto para a sala individual do voo.
   */
  emitFlightUpdate(flightData: any) {
    if (!this.server) {
      this.logger.warn('Servidor Socket.io não inicializado. Ignorando emit.');
      return;
    }
    // Emite para a sala de monitoramento em tempo real do Recife
    this.server.to('rec:live').emit('flight:update', flightData);

    // Emite para a sala específica do voo (caso o cliente queira acompanhar apenas um voo)
    if (flightData.callsign) {
      this.server
        .to(`flight:${flightData.callsign}`)
        .emit('flight:update', flightData);
    }
  }

  /**
   * Transmite um alerta de alteração de status/atraso de voo em tempo real.
   */
  emitAlert(alertData: any) {
    if (!this.server) return;
    this.server.to('rec:live').emit('flight:alert', alertData);
    if (alertData.callsign) {
      this.server
        .to(`flight:${alertData.callsign}`)
        .emit('flight:alert', alertData);
    }
  }

  /**
   * Transmite a confirmação de pouso de um voo no REC.
   */
  emitLanded(landedData: any) {
    if (!this.server) return;
    this.server.to('rec:live').emit('flight:landed', landedData);
    if (landedData.callsign) {
      this.server
        .to(`flight:${landedData.callsign}`)
        .emit('flight:landed', landedData);
    }
  }

  /**
   * Transmite a confirmação de decolagem de um voo partindo do REC.
   */
  emitDeparted(departedData: any) {
    if (!this.server) return;
    this.server.to('rec:live').emit('flight:departed', departedData);
    if (departedData.callsign) {
      this.server
        .to(`flight:${departedData.callsign}`)
        .emit('flight:departed', departedData);
    }
  }
}
