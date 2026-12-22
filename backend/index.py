"""Ponto de entrada da API na Vercel (`vercel.json`, serviço `api`). Ver `docs/DEPLOY.md`."""

import sys
from pathlib import Path

# Layout `src/`: não depende de a plataforma instalar o próprio pacote.
sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))

from nico.app import app  # noqa: E402

__all__ = ["app"]
