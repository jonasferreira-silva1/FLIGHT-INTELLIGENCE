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
  1. Exige a presença do manifesto `checksums.json`;
  2. Recalcula o SHA-256 de cada arquivo em blocos;
  3. Compara os hashes em tempo constante com `hmac.compare_digest()`;
  4. **Falha fechado (Fail-Closed):** Se o manifesto faltar ou se **1 único byte** do modelo for adulterado, levanta `RuntimeError` e bloqueia a chamada ao `joblib.load()`.

---

## 3. Trade-offs e Evoluções Futuras

* **Por que SHA-256 no build é um ganho prático — e qual seu limite?**
  * *Ganho:* Garante integridade contra adulteração em volumes montados ou alterações pós-build em runtime. Somado ao `read_only: true` e `appuser`, impede que um atacante dentro do container modifique o `.joblib` e force um reload malicioso.
  * *Limite / Próximo passo:* Se um atacante comprometesse a imagem inteira no registro ou o pipeline de build, poderia regenerar o `checksums.json` junto. Para eliminar por completo a classe de vulnerabilidade de desserialização `pickle`, o próximo degrau de maturidade em produção é exportar modelos para formatos estritamente de dados (como **ONNX** ou **SafeTensors**) ou assinar os artefatos com chave privada externa (**Cosign / Sigstore**).
* **Higiene SAST adicional:** Substituímos `hashlib.md5()` em `get_callsign_hash_value()` por `hashlib.sha256()`, eliminando uso de algoritmo criptográfico fraco e evitando alertas desnecessários em ferramentas SAST (Semgrep/Bandit).

---

## 4. Testes Automatizados de Segurança (`pytest`)

Criamos a suíte [`apps/ml/tests/test_security.py`](../../apps/ml/tests/test_security.py) cobrindo:
1. Geração correta de `classifier.joblib`, `regressor.joblib` e manifesto `checksums.json` SHA-256.
2. Bloqueio **Fail-Closed** quando `checksums.json` está ausente (provando via *spy* que `joblib.load()` não é invocado).
3. Bloqueio **Fail-Closed** quando 1 byte de `classifier.joblib` é adulterado (provando que `joblib.load()` nunca é chamado sobre arquivo corrompido).
4. Carregamento íntegro e resposta saudável nos fluxos `/health` e `/predict` sem vazamento de detalhes internos de exceção.
