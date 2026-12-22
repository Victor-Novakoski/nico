import json
import runpy
from pathlib import Path

import pytest
from fastapi import Request

from nico.app import app
from nico.client_ip import client_ip

ROOT = Path(__file__).resolve().parents[2]


def request(forwarded=None, client=("192.0.2.1", 1234)):
    headers = [] if forwarded is None else [(b"x-forwarded-for", forwarded.encode())]
    return Request({"type": "http", "headers": headers, "client": client})


def test_header_is_ignored_outside_vercel(monkeypatch):
    monkeypatch.delenv("VERCEL", raising=False)
    assert client_ip(request("203.0.113.9")) == "192.0.2.1"


def test_vercel_uses_forwarded_header(monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    assert client_ip(request("203.0.113.9")) == "203.0.113.9"
    assert client_ip(request("203.0.113.9, 10.0.0.1")) == "203.0.113.9"


@pytest.mark.parametrize("forwarded", [None, "", "lixo", "a" * 500])
def test_vercel_without_valid_header_uses_connection(monkeypatch, forwarded):
    monkeypatch.setenv("VERCEL", "1")
    assert client_ip(request(forwarded)) == "192.0.2.1"


def test_no_connection_address(monkeypatch):
    monkeypatch.delenv("VERCEL", raising=False)
    assert client_ip(request(client=None)) == "desconhecido"


def test_ipv6_is_grouped_by_network(monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    first = client_ip(request("2001:db8:1:2::1"))
    assert first == client_ip(request("2001:db8:1:2:ffff::9")) == "2001:db8:1:2::/64"
    assert client_ip(request("2001:db8:1:3::1")) != first
    assert client_ip(request("::ffff:203.0.113.9")) == "203.0.113.9"


def test_vercel_entrypoint_exposes_the_app():
    services = json.loads((ROOT / "vercel.json").read_text())["services"]
    assert services["api"] == {"root": "backend/", "entrypoint": "index:app"}
    assert runpy.run_path(str(ROOT / "backend" / "index.py"))["app"] is app
