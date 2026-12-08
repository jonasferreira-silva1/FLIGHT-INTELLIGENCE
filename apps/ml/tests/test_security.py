import json
import os
import sys
from fastapi import HTTPException
import joblib
import pytest

# Garante importação a partir de apps/ml
ML_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

from app import main as ml_main
from model.train import CHECKSUMS_FILENAME, MODEL_FILES, train_models


def test_train_generates_models_and_sha256_manifest(tmp_path):
    checksums = train_models(output_dir=str(tmp_path))

    assert set(checksums.keys()) == set(MODEL_FILES)
    for filename in MODEL_FILES:
        assert (tmp_path / filename).exists()
        assert len(checksums[filename]) == 64

    manifest = json.loads((tmp_path / CHECKSUMS_FILENAME).read_text(encoding='utf-8'))
    assert manifest == checksums


def test_fail_closed_when_checksum_manifest_missing(tmp_path, monkeypatch):
    train_models(output_dir=str(tmp_path))
    (tmp_path / CHECKSUMS_FILENAME).unlink()

    called = False

    def spy_joblib_load(_path):
        nonlocal called
        called = True

    monkeypatch.setattr(joblib, 'load', spy_joblib_load)

    with pytest.raises(RuntimeError, match='Manifesto de integridade ausente'):
        ml_main.load_models(model_dir=str(tmp_path))

    assert called is False


def test_fail_closed_when_model_tampered_blocks_deserialization(tmp_path, monkeypatch):
    train_models(output_dir=str(tmp_path))

    # Adultera 1 byte do artefato serializado simulando ataque de tampering
    classifier_path = tmp_path / 'classifier.joblib'
    original_bytes = classifier_path.read_bytes()
    tampered_bytes = bytes([original_bytes[0] ^ 0xFF]) + original_bytes[1:]
    classifier_path.write_bytes(tampered_bytes)

    called = False

    def spy_joblib_load(_path):
        nonlocal called
        called = True

    monkeypatch.setattr(joblib, 'load', spy_joblib_load)

    with pytest.raises(RuntimeError, match='Falha de integridade SHA-256'):
        ml_main.load_models(model_dir=str(tmp_path))

    # Prova que joblib.load() NUNCA foi invocado sobre o arquivo adulterado
    assert called is False


def test_external_env_hash_blocks_even_if_both_model_and_manifest_tampered(tmp_path, monkeypatch):
    original_checksums = train_models(output_dir=str(tmp_path))
    monkeypatch.setenv('ML_CLASSIFIER_SHA256', original_checksums['classifier.joblib'])
    monkeypatch.setenv('ML_REGRESSOR_SHA256', original_checksums['regressor.joblib'])

    # Atacante altera o .joblib E também atualiza o checksums.json local
    classifier_path = tmp_path / 'classifier.joblib'
    tampered_bytes = b'malicious-payload' + classifier_path.read_bytes()[17:]
    classifier_path.write_bytes(tampered_bytes)

    forged_hash = ml_main.compute_sha256(str(classifier_path))
    (tmp_path / CHECKSUMS_FILENAME).write_text(
        json.dumps({**original_checksums, 'classifier.joblib': forged_hash}),
        encoding='utf-8',
    )

    called = False

    def spy_joblib_load(_path):
        nonlocal called
        called = True

    monkeypatch.setattr(joblib, 'load', spy_joblib_load)

    with pytest.raises(RuntimeError, match='Falha de integridade SHA-256'):
        ml_main.load_models(model_dir=str(tmp_path))

    assert called is False


def test_load_models_and_predict_endpoints_succeed(tmp_path):
    train_models(output_dir=str(tmp_path))
    ml_main.classifier = None
    ml_main.regressor = None

    ml_main.load_models(model_dir=str(tmp_path))

    assert ml_main.health_check() == {'status': 'healthy', 'models_loaded': True}

    pred = ml_main.predict(
        ml_main.PredictRequest(
            callsign='GLO1234',
            scheduled_dep='2026-12-08T18:00:00Z',
            origin='GRU',
            destination='REC',
            airline='G3',
        )
    )
    assert isinstance(pred.delay_predicted, bool)
    assert isinstance(pred.delay_minutes_estimate, int)
    assert 0.0 <= pred.confidence <= 1.0

    with pytest.raises(HTTPException) as exc_info:
        ml_main.predict(
            ml_main.PredictRequest(
                callsign='GLO1234',
                scheduled_dep='data-invalida',
                origin='GRU',
                destination='REC',
                airline='G3',
            )
        )
    assert exc_info.value.status_code == 400
    assert 'Erro:' not in exc_info.value.detail
