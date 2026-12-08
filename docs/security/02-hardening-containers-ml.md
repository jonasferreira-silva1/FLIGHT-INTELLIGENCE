# Etapa 3 — Hardening de Contêineres & Integridade de Modelos (`SEC-003`)

> **Projeto:** REC Flight Intelligence  
> **Data:** Dezembro de 2026  
> **Escopo:** Microserviço de Machine Learning (`apps/ml` — FastAPI + scikit-learn)  
> **Rastreabilidade:** Mitigação do item `SEC-003` em `docs/security/vulnerabilidades.md`  

---

## 1. Por que este Hardening era Urgente? (Severidade Alta)

Na Modelagem de Ameaças (STRIDE), identificamos uma combinação crítica de dois riscos no serviço de Machine Learning:

1. **Execução como `root` (Elevação de Privilégio):** O [`apps/ml/Dockerfile`](../../apps/ml/Dockerfile) original não declarava a diretiva `USER`, executando o servidor Uvicorn com UID `0` (`root`). Caso um invasor explorasse qualquer falha em biblioteca Python, já iniciaria a invasão com poder administrativo total dentro do container — facilitando técnicas de *Container Escape*.
2. **Desserialização via `joblib.load()` (Adulteração / RCE):** O arquivo [`apps/ml/app/main.py`](../../apps/ml/app/main.py) carrega modelos treinados (`.joblib`) no startup. Internamente, o `joblib` utiliza o módulo `pickle` do Python, que **executa código arbitrário** ao desserializar um arquivo binário malicioso (OWASP **A08:2021 Software & Data Integrity Failures**).

---

## 2. Arquitetura de Defesa em Profundidade Aplicada

Em vez de aplicar uma única trava isolada, construímos camadas independentes de proteção (*Defense in Depth*):

```mermaid
flowchart LR
    B["1. Multi-stage Build<br/>(train.py + checksums.json)"] --> R["2. Runner Non-Root<br/>(USER appuser / UID 1001)"]
    R --> FS["3. Permissões & Read-Only<br/>(chmod a-w + read_only: true)"]
    FS --> SHA["4. Verificação SHA-256<br/>(Fail-Closed antes de joblib.load)"]
    SHA --> ML["5. FastAPI /predict Seguro"]
```

### Camada 1: Multi-stage Build & Usuário Não-Privilegiado (`non-root`)
* O `apps/ml/Dockerfile` foi reestruturado em dois estágios (`builder` e `runner`).
* No estágio final (`runner`), criamos o grupo `mlgroup` e o usuário de sistema sem shell interativo (`--shell /sbin/nologin`) com UID/GID `1001`:
  ```dockerfile
  RUN groupadd --system --gid 1001 mlgroup && \
      useradd --system --uid 1001 --gid mlgroup --no-create-home --shell /sbin/nologin appuser
  USER appuser
  ```

### Camada 2: Princípio do Menor Privilégio & Sistema de Arquivos Imutável
* Os diretórios `/app/app` e `/app/model` pertencem a `root:mlgroup` com permissões restritas de leitura/execução (`chmod -R a-w,u=rX,g=rX,o= /app`).
* No [`docker-compose.yml`](../../docker-compose.yml), o serviço `ml` passou a operar com:
  * **`read_only: true`:** Todo o sistema de arquivos raiz do container fica montado como somente leitura.
  * **`tmpfs: [/tmp:noexec,nosuid,size=64m]`:** Área temporária em RAM sem permissão de execução de binários (`noexec`).
  * **`cap_drop: [ALL]`:** Remove todas as *Linux Capabilities* desnecessárias do kernel.
  * **`security_opt: [no-new-privileges:true]`:** Bloqueia escalonamento de privilégios via `setuid`.

### Camada 3: Integridade Criptográfica *Fail-Closed* (SHA-256)
* Durante o treinamento em [`apps/ml/model/train.py`](../../apps/ml/model/train.py), o script agora gera o manifesto `model/checksums.json` contendo o hash **SHA-256** de `classifier.joblib` e `regressor.joblib`.
* Antes de chamar `joblib.load()`, a função `verify_model_integrity()` em [`apps/ml/app/main.py`](../../apps/ml/app/main.py):
  1. Prioriza hashes fixados externamente via variáveis de ambiente (`ML_CLASSIFIER_SHA256` / `ML_REGRESSOR_SHA256`);
  2. Caso não definidos externamente, exige a presença do manifesto `checksums.json` gravado na camada imutável da imagem;
  3. Recalcula o SHA-256 de cada arquivo em blocos e compara em tempo constante com `hmac.compare_digest()`;
  4. **Falha fechado (Fail-Closed):** Protege contra corrupção e adulteração do artefato quando o manifesto (ou hash externo) é confiável, bloqueando `joblib.load()` com `RuntimeError`.

---

## 3. Limitações Conhecidas, Trade-offs e Evoluções Futuras

* **Limitação do `checksums.json` co-localizado (por que `SEC-003` fica como `Parcialmente mitigado`):**
  * *O problema:* Sem injeção externa de hash, `checksums.json` fica no mesmo diretório dos `.joblib`. Quem tiver permissão de escrita naquele local conseguiria alterar ambos os arquivos. Em runtime, `read_only: true` e `chmod a-w` fecham a escrita dentro do container, e as variáveis `ML_CLASSIFIER_SHA256` / `ML_REGRESSOR_SHA256` permitem ancorar os hashes fora do diretório do modelo.
  * *O que fecha a vulnerabilidade na raiz:* Mesmo com hash SHA-256, `joblib` ainda depende de `pickle`. Para eliminar a classe de RCE por desserialização e marcar `SEC-003` como totalmente mitigado, o próximo passo é **migrar os modelos para formatos sem execução de código (`ONNX` ou `skops`)** ou adotar **assinatura criptográfica externa dos artefatos (`Cosign` ou HMAC com chave fora do container)**.
* **Higiene SAST adicional:** Substituição de `hashlib.md5()` em `get_callsign_hash_value()` por `hashlib.sha256()`, eliminando uso de algoritmo fraco e reduzindo falsos positivos em scanners SAST (Semgrep/Bandit).

---

## 4. Testes Automatizados de Segurança (`pytest`)

Criamos a suíte [`apps/ml/tests/test_security.py`](../../apps/ml/tests/test_security.py) cobrindo:
1. Geração correta de `classifier.joblib`, `regressor.joblib` e manifesto `checksums.json` SHA-256.
2. Bloqueio **Fail-Closed** quando `checksums.json` está ausente (provando via *spy* que `joblib.load()` não é invocado).
3. Bloqueio **Fail-Closed** quando 1 byte de `classifier.joblib` é adulterado (provando que `joblib.load()` nunca é chamado sobre arquivo corrompido).
4. Bloqueio **Fail-Closed** com `ML_CLASSIFIER_SHA256` externo mesmo quando um atacante adultera tanto `.joblib` quanto `checksums.json` local.
5. Carregamento íntegro e resposta saudável nos fluxos `/health` e `/predict` sem vazamento de detalhes internos de exceção.
