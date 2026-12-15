# Registro Vivo de Vulnerabilidades e Riscos de Segurança

> **Projeto:** REC Flight Intelligence  
> **Responsável:** Engenharia DevSecOps  
> **Status:** Ativo / Em Monitoramento Contínuo  
> **Última Atualização:** Novembro de 2026  

---

## 1. Visão Geral e Propósito

Este documento funciona como o **Security Tracking Board** (Registro Vivo) do monorepo REC Flight Intelligence. Qualquer vulnerabilidade detectada por ferramentas automatizadas (SAST, SCA, DAST, Secret Scanning) ou mapeada em revisões manuais de código e modelagem de ameaças deve ser catalogada aqui.

### Ciclo de Vida de uma Vulnerabilidade
```mermaid
stateDiagram-v2
    [*] --> Aberto: Identificação
    Aberto --> Em_Analise: Triagem & Avaliação de Impacto
    Em_Analise --> Em_Mitigacao: Planejamento / Pull Request
    Em_Mitigacao --> Mitigado: Hardening Aplicado & Validado no CI
    Mitigado --> [*]: Fechamento pós-Deploy
```

### Classificação de Severidade (CVSS v3.1 Simplificado)
* **Crítica (9.0 - 10.0):** Execução remota de código (RCE), vazamento irrestrito de banco ou credenciais de produção.
* **Alta (7.0 - 8.9):** Containers rodando como `root`, portas de banco/cache expostas publicamente sem senha, vulnerabilidades conhecidas com exploit público.
* **Média (4.0 - 6.9):** CORS irrestrito (`*`), ausência de cabeçalhos de proteção (`helmet`), falta de rate limiting ou validação de entrada sem sanitização.
* **Baixa (0.1 - 3.9):** Informações de versão em cabeçalhos HTTP, avisos informativos de linter e dependências de build sem impacto em produção.

---

## 2. Matriz Viva de Vulnerabilidades

| ID | Componente / Onde | Descrição do Risco | OWASP Top 10 | Severidade | Status | Mitigação Planejada |
| :--- | :--- | :--- | :--- | :---: | :---: | :--- |
| **`SEC-001`** | `apps/api/src/main.ts` | CORS aberto para qualquer origem (`*`) e ausência de cabeçalhos HTTP defensivos (sem `helmet`). | A05:2021 Security Misconfiguration | **Média** | `Mitigado` | CORS restrito via `CORS_ORIGINS`/`FRONTEND_URL` (*Fail-Closed* em produção), middleware `helmet()`, `ValidationPipe` global, `ParseUUIDPipe` e Swagger desabilitado em prod. |
| **`SEC-002`** | `docker-compose.yml` | Portas do PostgreSQL (`5432`) e Redis (`6379`) expostas no host; credenciais padrão (`rec:rec`) em texto puro; Redis sem senha. | A07:2021 Identification & Auth Failures | **Alta** | `Mitigado` | Portas vinculadas a `127.0.0.1`, rede isolada `flight-network`, Redis com `--requirepass`, `no-new-privileges` e `.env.example`. |
| **`SEC-003`** | `apps/ml/Dockerfile` / `main.py` | Container FastAPI executando como usuário `root` (UID 0) com desserialização de modelos via `joblib.load()`. | A08:2021 Software & Data Integrity | **Alta** | `Parcialmente mitigado` | Multi-stage `USER appuser` (UID 1001), `read_only: true`, `cap_drop: ALL` e SHA-256 *Fail-Closed* (com suporte a hash via env). Próximo passo: migrar de `pickle`/`joblib` para ONNX/skops ou assinatura externa. |
| **`SEC-004`** | Monorepo (`package.json`) | 239 vulnerabilidades em dependências de terceiros identificadas via `pnpm audit` (8 críticas, 105 altas). | A06:2021 Vulnerable & Outdated Components | **Alta** | `Aberto` | Executar auditoria direcionada (SCA), isolar dependências de dev/build e atualizar pacotes com patches. |
| **`SEC-005`** | `.github/workflows/ci.yml` | Ausência de Security Gates automatizados no pipeline (sem SAST, SCA e Secret Scanning). | A05:2021 Security Misconfiguration | **Média** | `Aberto` | Adicionar jobs no GitHub Actions com Gitleaks (segredos), Semgrep (SAST) e pnpm audit/Trivy (SCA). |
| **`SEC-006`** | `apps/api` (WebSocket) | Gateway Socket.io sem controle de taxa (*Rate Limiting*) ou autenticação para inscrição em salas. | A04:2021 Insecure Design | **Média** | `Mitigado` | HTTP Rate Limiting (`ThrottlerGuard`), CORS restrito no Socket.io, regex de salas (`rec:live` / `flight:*`), limite de conexões/IP e eventos/socket (estado em memória para instância única). |

---

## 3. Detalhamento Técnico das Vulnerabilidades

### `SEC-001`: CORS Irrestrito e Ausência de Cabeçalhos de Segurança
* **Local:** `apps/api/src/main.ts`, `apps/api/src/security/security.config.ts` e `apps/api/src/flights/flights.gateway.ts`
* **Impacto:** Qualquer site externo malicioso aberto pelo usuário poderia emitir chamadas ou abrir conexões WebSocket cruzadas para a API.
* **Decisões de Engenharia & Controles Aplicados:**
  1. **CORS por Allowlist & *Fail-Closed*:** `getAllowedOrigins()` exige `CORS_ORIGINS` ou `FRONTEND_URL` em produção (retornando lista vazia caso ausente). Aplicado de forma compartilhada no Express HTTP e no Socket.io Gateway.
  2. **Cabeçalhos Defensivos (`helmet`):** Remoção de `X-Powered-By`, inclusão de `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN` e demais headers padrão do Helmet.
  3. **Sanitização & Redução de Superfície:** `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`, `ParseUUIDPipe` em parâmetros `:id` e Swagger (`/docs`) restrito fora de produção.
  4. **Documentação Técnica:** Detalhado em [`docs/security/03-hardening-api-nestjs.md`](./03-hardening-api-nestjs.md).
* **Status:** `Mitigado`

---

### `SEC-002`: Credenciais Expostas e Portas Públicas de Infraestrutura
* **Local:** `docker-compose.yml:27,48-58`
* **Impacto:** Caso a máquina virtual ou droplet em nuvem tenha a porta 5432 ou 6379 exposta na interface de rede pública (`0.0.0.0`), atacantes conseguem varreduras automatizadas, acesso ao banco de dados e injeção de dados no Redis.
* **Decisões de Engenharia & Critérios de Hardening:**
  1. **Política Fail-Closed nas Variáveis de Ambiente:** Substituição da sintaxe de fallback (`${VAR:-padrao}`) pela sintaxe de obrigatoriedade restrita (`${VAR:?mensagem}`). Se o desenvolvedor tentar rodar `docker compose up` sem configurar o `.env`, o Compose interrompe imediatamente o startup, impedindo execução com senhas padrão públicas.
  2. **Isolamento de Rede:** Criação da bridge dedicada `flight-network`, segregando o tráfego dos contêineres do tráfego geral da máquina host.
  3. **Restrição de Loopback (127.0.0.1):** As portas do PostgreSQL (`5432`), Redis (`6379`) e FastAPI (`8000`) deixaram de escutar em `0.0.0.0` e foram amarradas exclusivamente em `127.0.0.1` para inspeção local segura, sem exposição à LAN/WAN.
  4. **Proteção de Privilégios (`no-new-privileges:true`):** Adicionado a todos os serviços (`web`, `api`, `ml`, `cache`, `db`) para impedir que processos filhos ganhem mais privilégios do que o processo pai.
  5. **Análise Crítica de Trade-off (CLI vs Config File para Redis):** O uso inicial de `--requirepass` via flag de CLI no `docker-compose.yml` resolve a falta de autenticação no Redis, mas tem a limitação de expor a senha em `docker inspect` ou `ps aux`. A evolução para ambientes de produção orquestrados deve adotar arquivos de configuração restritos (`redis.conf` com permissão 400) ou **Docker Secrets / HashiCorp Vault**.
* **Status:** `Mitigado (com política Fail-Closed)`

---

### `SEC-003`: Container de Machine Learning Executando como Root
* **Local:** `apps/ml/Dockerfile`, `apps/ml/model/train.py`, `apps/ml/app/main.py` e `docker-compose.yml`
* **Impacto:** O endpoint `/predict` desserializa modelos `.joblib`. Se houver comprometimento de artefatos ou exploração de falhas em bibliotecas como `numpy`/`scikit-learn`, o atacante obtém um shell interativo com UID 0 (root), viabilizando escape de container.
* **Decisões de Engenharia & Critérios de Hardening Aplicados:**
  1. **Multi-stage & Usuário Sem Privilégios:** Criação de `mlgroup` / `appuser` (UID/GID `1001`) sem shell interativo (`--shell /sbin/nologin`) e execução com `USER appuser`.
  2. **Sistema de Arquivos Imutável & Mínimo Privilégio:** Permissões `chmod -R a-w,u=rX,g=rX,o= /app` no container, combinadas com `read_only: true`, `tmpfs` (`noexec,nosuid`), `cap_drop: [ALL]` e `no-new-privileges:true` no `docker-compose.yml`.
  3. **Integridade Criptográfica *Fail-Closed* (SHA-256):** `train.py` gera `model/checksums.json`, e `verify_model_integrity()` valida os hashes com `hmac.compare_digest()` **antes** de chamar `joblib.load()`. Também aceita fixação externa via `ML_CLASSIFIER_SHA256` e `ML_REGRESSOR_SHA256` (que têm precedência sobre o manifesto local).
  4. **Limitação Conhecida & Trade-off:** Sem variáveis externas, `checksums.json` reside no mesmo diretório dos `.joblib`; portanto, o hash local protege contra corrupção e adulteração quando o manifesto é confiável (ou quando o runtime é `read_only: true`), mas quem tiver escrita nesse caminho alteraria ambos. O fechamento total do `SEC-003` requer migrar para formato sem `pickle` (**ONNX / skops**) ou assinatura criptográfica externa (**Cosign / HMAC**).
  5. **Documentação Técnica:** Detalhado em [`docs/security/02-hardening-containers-ml.md`](./02-hardening-containers-ml.md).
* **Status:** `Parcialmente mitigado` (pendente migração de `joblib`/`pickle` para ONNX/skops ou assinatura externa)

---

### `SEC-004`: Auditoria de Dependências de Terceiros (SCA)
* **Local:** Raiz do monorepo e `pnpm-lock.yaml`
* **Impacto:** Bibliotecas com vulnerabilidades conhecidas (CVEs catalogadas) podem ser exploradas para ataques de DoS ou injeção de protótipo (Prototype Pollution).
* **Critério de Aceite da Correção:**
  1. `pnpm audit --prod` deve retornar 0 vulnerabilidades de severidade Alta ou Crítica nos pacotes empacotados para produção.
  2. Resoluções forçadas de versões (*overrides/resolutions*) em `package.json` para pacotes transitivos com correção disponível.

---

### `SEC-005`: Pipeline de CI/CD sem Barreiras de Segurança (Security Gates)
* **Local:** `.github/workflows/ci.yml`
* **Impacto:** Código com falhas óbvias ou segredos comitados (chaves OpenSky, tokens de API, senhas) chega à branch `main` e ao ambiente de produção sem ser barrado.
* **Critério de Aceite da Correção:**
  1. Step de **Secret Scanning** com Gitleaks bloqueando commits que contenham chaves privadas.
  2. Step de **SAST** com Semgrep analisando regras de segurança para TypeScript e Python.
  3. Step de **SCA** falhando a build se novas dependências com severidade crítica forem introduzidas.

---

## 4. Histórico de Auditoria e Fechamentos

| Data | ID | Ação Realizada | Autor / Commit |
| :--- | :---: | :--- | :--- |
| 23/11/2026 | `SEC-000` | Correção de falha de lint no CI (`approachKey` não utilizado) liberando a base de testes automatizados. | Jonas / `0ef6d51` |
| 26/11/2026 | Todos | Criação formal da Matriz Viva de Riscos e abertura dos itens `SEC-001` a `SEC-006`. | Equipe DevSecOps |
| 26/11/2026 | `SEC-002` | Hardening de Infraestrutura: restrição de portas para `127.0.0.1`, isolamento na rede `flight-network`, autenticação no Redis e criação do `.env.example`. | Equipe DevSecOps / `43f8592` |
| 26/11/2026 | `SEC-002` | Refatoração de Segurança Fail-Closed: remoção de fallback de senhas, validação estrita com `:?` e `no-new-privileges` global. | Equipe DevSecOps / `d2eec25` |
| 08/12/2026 | `SEC-003` | Hardening do container ML: multi-stage `non-root` (`appuser` UID 1001), `read_only: true`, `cap_drop: ALL` e verificação SHA-256 *Fail-Closed* antes de `joblib.load()`. | Equipe DevSecOps / `e25a1fa`, `7a54347` |
| 15/12/2026 | `SEC-001`, `SEC-006` | Hardening da API NestJS: `helmet`, CORS restrito (HTTP + WS), `ValidationPipe`, `ParseUUIDPipe`, `ThrottlerGuard` (429) e validação/rate-limit de salas no WebSocket. | Equipe DevSecOps |

---

## 5. Registro de Evidências Técnicas (Hardening & Fail-Closed)

### Evidência 1: Histórico de Alterações de Senhas (`git log -S`)
```text
$ git log -S"rec_secure_pass" --oneline
d2eec25 fix(infra): aplicar politica fail-closed nas credenciais e no-new-privileges global (SEC-002)
43f8592 feat(infra): aplicar hardening no docker-compose e isolamento seguro de segredos (SEC-002)
```
* **Conclusão:** O commit `43f8592` introduziu a variável com fallback padrão (`:-`), e o commit `d2eec25` removeu a string completamente, instituindo a política *Fail-Closed*.

### Evidência 2: Teste de Fail-Closed no Docker Compose
* **Sem arquivo `.env` (ou com `.env` vazio gerado pelo `.env.example`):**
  ```powershell
  PS C:\DEV\aeroport\FLIGHT-INTELLIGENCE> docker compose config
  error while interpolating services.api.environment.[]: required variable POSTGRES_PASSWORD is missing a value: Defina POSTGRES_PASSWORD no arquivo .env
  ```
  *Código de saída:* `1` (Abortado — o sistema se recusa a subir sem variáveis definidas).
* **Com `.env` preenchido via CSPRNG (Hexadecimal seguro):**
  ```powershell
  PS C:\DEV\aeroport\FLIGHT-INTELLIGENCE> docker compose config -q
  # Exit code: 0 (Sucesso — configuração validada sem expor senhas no código)
  ```

### Evidência 3: Hardening do Container ML e Verificação SHA-256 (`SEC-003`)
* **Testes automatizados (`pytest apps/ml/tests/test_security.py -v`):** `5 passed` — valida geração de manifesto SHA-256, bloqueio *Fail-Closed* se `checksums.json` faltar, se 1 byte de `classifier.joblib` for adulterado, e se tanto `.joblib` quanto `checksums.json` local forem alterados quando `ML_CLASSIFIER_SHA256` é fixado externamente (com *spy* provando que `joblib.load()` não é invocado).
* **Execução isolada do container (`--read-only --cap-drop ALL --security-opt no-new-privileges:true`):**
  ```text
  uid=1001(appuser) gid=1001(mlgroup) groups=1001(mlgroup)
  touch: cannot touch '/app/model/classifier.joblib': Permission denied
  Modelos de Machine Learning verificados (SHA-256) e carregados com sucesso!
  {'status': 'healthy', 'models_loaded': True}
  ```

### Evidência 4: Hardening HTTP, CORS, Rate Limiting e WebSocket (`SEC-001` & `SEC-006`)
* **Testes Unitários (`pnpm --filter api test`):** `4 suites passed, 15 tests passed` (incluindo `security.config.spec.ts` validando *Fail-Closed* em produção e regex de salas).
* **Testes E2E (`pnpm --filter api test:e2e`):** `3 suites passed, 25 tests passed` (incluindo `test/security.e2e-spec.ts` comprovando headers do Helmet, bloqueio CORS HTTP e WebSocket, `400` para `:id` inválido, rejeição de sala `admin:secret` e HTTP `429 Too Many Requests` no `ThrottlerGuard`).
