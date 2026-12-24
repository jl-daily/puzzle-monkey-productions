#!/usr/bin/env python3
"""Minimal HTTP CONNECT proxy: Pixel-only direct IPv4 egress (127.0.0.1:8888).

Why: the Pixel 4 XL's rotating IPv6 privacy addresses make PO tokens and
googlevideo URLs go stale mid-flight (403s). Forcing all companion/Invidious
egress through one stable exit IP keeps tokens consistent. All egress is direct IPv4 from the Pixel itself (136.56.135.205
household IPv4); no other machine is in the path.
Binds localhost only; no auth (single-user phone).
"""

import select
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def connect_v4(host, port):
    infos = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)
    last = None
    for fam, stype, proto, _canon, addr in infos:
        s = socket.socket(fam, stype, proto)
        s.settimeout(20)
        try:
            s.connect(addr)
            return s
        except OSError as e:
            last = e
            s.close()
    raise last or OSError("no A records for %s" % host)


def connect_upstream(host, port):
    """Pixel-only direct IPv4 egress (Mac hop removed 2026-12-24 per James)."""
    return connect_v4(host, port)


def tunnel(a, b):
    try:
        while True:
            r, _, _ = select.select([a, b], [], [], 60)
            if not r:
                break
            for src in r:
                data = src.recv(65536)
                if not data:
                    return
                (b if src is a else a).sendall(data)
    except (OSError, ValueError):
        pass
    finally:
        for s in (a, b):
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                s.close()
            except OSError:
                pass


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_CONNECT(self):
        host, _, port = self.path.rpartition(":")
        try:
            upstream = connect_upstream(host, int(port or 443))
        except Exception as e:
            self.send_response(502)
            self.end_headers()
            self.wfile.write(str(e).encode())
            return
        self.send_response(200, "Connection Established")
        self.end_headers()
        tunnel(self.connection, upstream)

    def _forward(self, method):
        # absolute-form: http://host[:port]/path
        url = self.path
        rest = url.split("://", 1)[-1]
        hostport, _, path = rest.partition("/")
        host, _, port = hostport.rpartition(":")
        port = int(port) if port.isdigit() else 80
        if not host:
            host = hostport
        path = "/" + path
        try:
            upstream = connect_upstream(host, port)
        except Exception as e:
            self.send_response(502)
            self.end_headers()
            self.wfile.write(str(e).encode())
            return
        headers = []
        for line in self.headers.raw_items():
            k, v = line
            if k.lower() not in ("proxy-connection", "connection", "host"):
                headers.append("%s: %s" % (k, v))
        req = ["%s %s HTTP/1.1" % (method, path), "Host: %s" % hostport] + headers
        body = b""
        length = self.headers.get("Content-Length")
        if length:
            body = self.rfile.read(int(length))
        upstream.sendall(("\r\n".join(req) + "\r\n\r\n").encode() + body)
        tunnel(upstream, self.connection)

    def do_GET(self):
        self._forward("GET")

    def do_POST(self):
        self._forward("POST")

    def do_HEAD(self):
        self._forward("HEAD")

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8888), Handler).serve_forever()
