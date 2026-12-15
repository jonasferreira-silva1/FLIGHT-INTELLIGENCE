# Etapa 4 — Hardening da API NestJS (`SEC-001` & `SEC-006`)

> **Projeto:** REC Flight Intelligence  
> **Data:** Dezembro de 2026  
> **Escopo:** Backend HTTP & WebSocket (`apps/api`)  
> **Rastreabilidade:** Mitigação dos itens `SEC-001` e `SEC-006` em `docs/security/vulnerabilidades.md`  

---

## 1. Cenário Anterior e Riscos Identificados

Na auditoria de baseline e na modelagem STRIDE, identificamos duas vulnerabilidades de exposição na camada de entrada da API NestJS:

1. **`SEC-001` — CORS Irrestrito & Ausência de Cabeçalhos Defensivos (OWASP A05:2021):**
   * `apps/api/src/main.ts` chamava `app.enableCors()` sem argumentos (`Access-Control-Allow-Origin: *`), permitindo que qualquer site externo fizesse chamadas para a API a partir do navegador do usuário.
   * `apps/api/src/flights/flights.gateway.ts` configurava `@WebSocketGateway({ cors: { origin: '*' } })`.
   * Não havia middleware `helmet` configurado (expondo `X-Powered-By: Express` e omitindo proteções contra MIME sniffing e clickjacking) nem `ValidationPipe` global.
2. **`SEC-006` — Ausência de Rate Limiting e Validação no WebSocket (OWASP A04:2021):**
   * Nenhuma rota HTTP possuía limite de taxa contra rajadas/scraping ou força bruta.
   * O evento `join:room` do Socket.io aceitava qualquer string arbitrária como nome de sala, sem limite de eventos por socket nem teto de conexões simultâneas por IP.
   * Parâmetros de rota `:id` não validavam formato UUID na borda HTTP.

---

## 2. Controles Implementados

### 2.1. Centralização de Segurança e Política *Fail-Closed* ([`security.config.ts`](../../apps/api/src/security/security.config.ts))
Criamos o módulo dedicado `apps/api/src/security/security.config.ts` para garantir que HTTP e WebSocket compartilhem exatamente as mesmas regras de origem:

* **CORS por Allowlist Explícita (`CORS_ORIGINS` / `FRONTEND_URL`):**
  * Aceita múltiplas origens separadas por vírgula com normalização de barra final.
  * Em ambiente de desenvolvimento/teste sem variável configurada, permite apenas `http://localhost:3000`.
  * **Política Fail-Closed em produção:** Se `NODE_ENV=production` e nem `CORS_ORIGINS` nem `FRONTEND_URL` estiverem definidos, `getAllowedOrigins()` retorna `[]`, bloqueando origens cruzadas por padrão.
* **Cabeçalhos Defensivos (`helmet`):**
  * Ativado globalmente via `configureAppSecurity(app)`: injeta `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, políticas de segurança de conteúdo e remove `X-Powered-By`.
* **Sanitização Global (`ValidationPipe` + `ParseUUIDPipe`):**
  * `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })` descarta propriedades inesperadas no corpo das requisições.
  * Rotas com `:id` em `flights.controller.ts` e `alerts.controller.ts` usam `ParseUUIDPipe`, rejeitando IDs malformados com `400 Bad Request` antes de atingir o Prisma ORM.
* **Superfície Reduzida em Produção:** O Swagger (`/docs`) deixou de ficar exposto automaticamente quando `NODE_ENV=production` (só sobe se `ENABLE_SWAGGER=true`).

### 2.2. Proteção contra Abuso & DoS (`SEC-006`)
* **HTTP Rate Limiting (`@nestjs/throttler`):**
  * Configurado globalmente em [`app.module.ts`](../../apps/api/src/app.module.ts) via `ThrottlerModule` + `APP_GUARD` (`ThrottlerGuard`), limitando por padrão em `120 req/min` por IP (ajustável via `RATE_LIMIT_MAX`) e retornando `429 Too Many Requests` ao exceder.
* **Hardening do Gateway WebSocket ([`flights.gateway.ts`](../../apps/api/src/flights/flights.gateway.ts)):**
  * **CORS dinâmico:** utiliza `buildSocketCorsOptions()`, bloqueando handshakes de origens não autorizadas.
  * **Validação estrita de salas:** regex `/^(rec:live|flight:[A-Za-z0-9_-]{2,16})$/` rejeitando salas arbitrárias no `join:room` e `leave:room`.
  * **Controle de recursos por cliente:** teto de `20` conexões simultâneas por IP (`MAX_WS_CONNECTIONS_PER_IP`), limite de `25` salas por socket (`MAX_ROOMS_PER_SOCKET`) e *rate limit* de `30` eventos de sala a cada `10s`.

---

## 3. Trade-offs e Limitações Conhecidas

* **Throttler e Conexões WebSocket em Memória:**
  * Tanto o `ThrottlerModule` padrão quanto os contadores de conexão por IP no `FlightsGateway` armazenam estado em **memória local** do processo Node.js.
  * *Evolução para escala horizontal:* Caso a API passe a rodar com múltiplas réplicas atrás de um *Load Balancer*, será necessário configurar o armazenamento distribuído no **Redis** (`@nest-lab/throttler-storage-redis` e `@socket.io/redis-adapter`) e definir `app.set('trust proxy', 1)` para ler corretamente o IP real atrás do proxy reverso.
* **Autenticação de Operadores:** O gateway valida o formato das salas e protege contra abuso/CORS, mas as rotas ainda são públicas para leitura do painel; se o sistema ganhar ações administrativas sensíveis no futuro, deve-se adicionar autenticação JWT nos endpoints `PATCH`/`DELETE` e no handshake WebSocket.

---

## 4. Cobertura de Testes Automatizados

* **Testes Unitários ([`security.config.spec.ts`](../../apps/api/src/security/security.config.spec.ts)):** Valida política Fail-Closed em produção, normalização de múltiplas origens em `CORS_ORIGINS` e regex de salas WebSocket.
* **Testes E2E de Segurança ([`security.e2e-spec.ts`](../../apps/api/test/security.e2e-spec.ts)):**
  1. Presença de `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN` e ausência de `X-Powered-By`.
  2. Liberação de CORS para origem confiável e bloqueio para origem externa maliciosa.
  3. Rejeição com `400 Bad Request` para `:id` não-UUID.
  4. Bloqueio de handshake WebSocket com `Origin` não autorizado e rejeição de sala fora do padrão (`admin:secret`).
  5. Disparo real de `429 Too Many Requests` pelo `ThrottlerGuard`.
